import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "../../client"
import type { ConversionSource } from "../../partials/conversion-event"
import type { AdsConversionEventType, MetaCapiStatus } from "../../schema"
import { metaCapiEventModel } from "../../schema"
import type { MetaCapiEventModel } from "../../types"
import { conversionIdempotencyKeyRepository } from "../conversion-idempotency-key"
import {
  conversionOrderOccurrenceRepository,
  type OrderOccurrenceHolder,
} from "../conversion-order-occurrence"
import {
  claimable,
  leaseHeldBy,
  leaseValues,
  pruneTerminalWithHistory,
  staleLease,
} from "../send-lease"

export type MetaCapiEventCreateValues = Omit<
  typeof metaCapiEventModel.$inferInsert,
  "id"
>

type FindWorkspaceEventInput = {
  id: string
  workspaceId: string
}

export type MetaCapiLeaseRef = FindWorkspaceEventInput & { claimToken: string }

/** Statuses a claimed (`sending`) event can be finished into. */
export type MetaCapiFinishStatus = Exclude<
  MetaCapiStatus,
  "pending" | "sending"
>

export type MetaCapiFinishSendingInput = MetaCapiLeaseRef & {
  to: MetaCapiFinishStatus
  capiSentAt?: Date
  capiError?: string | null
  /** The dataset the event went to; kept when omitted. */
  datasetId?: string
}

export type MetaCapiListStrandedInput = {
  /** `pending` rows untouched since before this are candidates. */
  pendingOlderThan: Date
  /** `sending` rows claimed longer ago than this (by the database clock) belong to a crashed worker. */
  sendingOlderThanMs: number
  /** Applies to each of the two windows. */
  limit: number
}

export type MetaCapiPruneInput = {
  /** Action sources that share one window; a bucket is pruned by its own statement. */
  actionSources: string[]
  /** Terminal rows of these sources that ended before this are deletable. */
  updatedBefore: Date
  /** Rows that occurred before this are past the raw retention: no history is kept for them. */
  retentionBefore: Date
  limit: number
}

export type MetaCapiRetryInput = FindWorkspaceEventInput & {
  /** Events older than this are not retried (Meta no longer accepts them). */
  occurredNotBefore: Date
  /** A `capiError` that must never be retried: the first request may have reached Meta. */
  excludedError: string
}

/** What a keyed insert needs beyond the rows: which of their source keys are reserved in the ledger. */
export type MetaCapiKeyedInsertOptions = {
  /** Source keys of the rows that a replay can name (a caller's idempotency key), kept after the row is pruned. */
  reservedSourceKeys?: ReadonlySet<string>
  /**
   * `oncePerOrder`: the rows (by source key) that take the order de-dup ledger. A row
   * that loses its key is taken back out and reported in `alreadySent`; a row with no
   * entry, or no `storeOrderId`, is never ledgered.
   */
  orderOccurrences?: ReadonlyMap<string, OrderOccurrenceTarget>
}

/** What a row needs to take the order ledger: its destination's Meta resource, its event and where it came from. */
export type OrderOccurrenceTarget = {
  metaResourceId: string
  eventType: AdsConversionEventType
  source: ConversionSource
}

export type MetaCapiKeyedInsertResult = {
  inserted: MetaCapiEventModel[]
  /** By source key: the rows refused because the order's occurrence was already sent, and who holds it. */
  alreadySent: Map<string, OrderOccurrenceHolder>
}

const eventConflictTarget = [
  metaCapiEventModel.workspaceId,
  metaCapiEventModel.channel,
  metaCapiEventModel.sourceKey,
]

/**
 * Inserts the rows that no working row holds, in `sourceKey` order (a stable sort,
 * so the first of a repeated key still wins): two concurrent batches sharing keys
 * then take the unique-index locks in the same order and cannot deadlock. A row
 * whose key is reserved is also written to the replay-key ledger in the same
 * transaction; a key the ledger already holds belongs to an event whose working
 * row was pruned, so that row is taken back out (it was never visible) and is
 * reported as not inserted, exactly like a key a working row holds.
 */
async function insertIgnoringHeldKeys(
  values: MetaCapiEventCreateValues[],
  tx: DatabaseClient,
  options: MetaCapiKeyedInsertOptions,
): Promise<MetaCapiKeyedInsertResult> {
  if (values.length === 0) {
    return { inserted: [], alreadySent: new Map() }
  }
  return await tx.transaction(async (inner) => {
    const inserted = await inner
      .insert(metaCapiEventModel)
      .values(
        values.toSorted(
          (a, b) =>
            Number(a.sourceKey > b.sourceKey) -
            Number(a.sourceKey < b.sourceKey),
        ),
      )
      .onConflictDoNothing({ target: eventConflictTarget })
      .returning()

    // Replays first: a row whose idempotency key is held is a replay, never an
    // occurrence (its key is the guarantee, so it must not reach the order ledger).
    const keyed = inserted.filter((row) =>
      options.reservedSourceKeys?.has(row.sourceKey),
    )
    const reserved = await conversionIdempotencyKeyRepository.reserve(
      keyed.map((row) => ({
        workspaceId: row.workspaceId,
        channel: row.channel,
        sourceKey: row.sourceKey,
        originId: row.id,
        requestHash: row.requestHash,
      })),
      inner,
    )
    const replays = new Set(
      keyed.filter((row) => !reserved.has(row.sourceKey)).map((row) => row.id),
    )
    const fresh = inserted.filter((row) => !replays.has(row.id))
    const { admitted, alreadySent } = await admitOrderOccurrences(
      fresh,
      inner,
      options.orderOccurrences,
    )
    const removed = [
      ...replays,
      ...fresh.filter((row) => !admitted.includes(row)).map((row) => row.id),
    ]
    if (removed.length > 0) {
      await inner
        .delete(metaCapiEventModel)
        .where(inArray(metaCapiEventModel.id, removed))
    }
    // A refused row never existed, so the key it reserved must not stay behind: a
    // later request with the same key would be answered as a replay of nothing.
    await conversionIdempotencyKeyRepository.release(
      fresh
        .filter(
          (row) =>
            alreadySent.has(row.sourceKey) && reserved.has(row.sourceKey),
        )
        .map((row) => ({
          workspaceId: row.workspaceId,
          channel: row.channel,
          sourceKey: row.sourceKey,
        })),
      inner,
    )

    return { inserted: admitted, alreadySent }
  })
}

/**
 * Takes the order ledger for the just-inserted rows that name an order, in the
 * transaction that inserted them (see `conversionOrderOccurrenceRepository.admit`: a
 * key held by an event that never reached Meta live is taken over). A row that loses
 * its key is reported with its holder; the caller deletes it, never having been visible.
 */
async function admitOrderOccurrences(
  inserted: MetaCapiEventModel[],
  tx: DatabaseClient,
  targets: ReadonlyMap<string, OrderOccurrenceTarget> | undefined,
): Promise<{
  admitted: MetaCapiEventModel[]
  alreadySent: Map<string, OrderOccurrenceHolder>
}> {
  const claims = inserted.flatMap((row) => {
    const target = targets?.get(row.sourceKey)
    return target && row.storeOrderId
      ? [
          {
            row,
            claim: {
              workspaceId: row.workspaceId,
              channel: row.channel,
              metaResourceId: target.metaResourceId,
              orderId: row.storeOrderId,
              eventType: target.eventType,
              source: target.source,
              originStore: "metaCapi" as const,
              originId: row.id,
            },
          },
        ]
      : []
  })
  if (claims.length === 0) {
    return { admitted: inserted, alreadySent: new Map() }
  }
  const refused = await conversionOrderOccurrenceRepository.admit(
    claims.map(({ claim }) => claim),
    tx,
  )
  const refusedRows = claims.filter(({ claim }) => refused.has(claim))
  const refusedIds = new Set(refusedRows.map(({ row }) => row.id))

  return {
    admitted: inserted.filter((row) => !refusedIds.has(row.id)),
    alreadySent: new Map(
      refusedRows.flatMap(({ row, claim }) => {
        const holder = refused.get(claim)
        return holder ? [[row.sourceKey, holder] as const] : []
      }),
    ),
  }
}

/** How many `resendOfEventId` hops the lineage read follows. */
const MAX_RESEND_LINEAGE_DEPTH = 10

export const metaCapiEventRepository = {
  /**
   * Inserts the event unless its `(workspaceId, channel, sourceKey)` is held (by a
   * working row, or, with `reserveKey`, by the replay-key ledger). Null when held.
   */
  async insertIgnoreDuplicate(
    values: MetaCapiEventCreateValues,
    tx: DatabaseClient = db,
    options: { reserveKey?: boolean } = {},
  ): Promise<MetaCapiEventModel | null> {
    const { inserted } = await insertIgnoringHeldKeys(
      [values],
      tx,
      options.reserveKey
        ? { reservedSourceKeys: new Set([values.sourceKey]) }
        : {},
    )

    return inserted[0] ?? null
  },

  /**
   * Inserts every row in one statement; a row whose `(workspaceId, channel,
   * sourceKey)` exists (or repeats earlier in the batch) is skipped. Returns the
   * rows that were inserted. See `insertIgnoringHeldKeys` for the ledger.
   */
  async insertManyIgnoreDuplicate(
    values: MetaCapiEventCreateValues[],
    tx: DatabaseClient = db,
    options: MetaCapiKeyedInsertOptions = {},
  ): Promise<MetaCapiEventModel[]> {
    return (await insertIgnoringHeldKeys(values, tx, options)).inserted
  },

  /**
   * `insertManyIgnoreDuplicate` for events that may take the `oncePerOrder` ledger
   * (`options.orderOccurrences`): also reports the rows refused because the order's
   * occurrence was already sent, by source key, with the holder.
   */
  async insertManyIgnoreDuplicateOrAlreadySent(
    values: MetaCapiEventCreateValues[],
    tx: DatabaseClient = db,
    options: MetaCapiKeyedInsertOptions = {},
  ): Promise<MetaCapiKeyedInsertResult> {
    return await insertIgnoringHeldKeys(values, tx, options)
  },

  /** The rows holding these source keys, in one query. */
  async findBySourceKeys(
    input: Pick<MetaCapiEventCreateValues, "workspaceId" | "channel"> & {
      sourceKeys: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel[]> {
    if (input.sourceKeys.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.channel, input.channel),
          inArray(metaCapiEventModel.sourceKey, input.sourceKeys),
        ),
      )
  },

  async findWorkspaceEvent(
    input: FindWorkspaceEventInput,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .select()
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)

    return row ?? null
  },

  /** The event's working row, locked `FOR UPDATE` until the transaction ends (null once pruned or deleted). */
  async lockWorkspaceEvent(
    input: FindWorkspaceEventInput,
    tx: DatabaseClient,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .select()
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
        ),
      )
      .for("update")

    return row ?? null
  },

  async findBySourceKey(
    input: Pick<
      MetaCapiEventCreateValues,
      "workspaceId" | "channel" | "sourceKey"
    >,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .select()
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.channel, input.channel),
          eq(metaCapiEventModel.sourceKey, input.sourceKey),
        ),
      )
      .limit(1)

    return row ?? null
  },

  // No FK cascade exists for the polymorphic integrationId; disconnect flows
  // must call this so stale rows stop occupying the sourceKey dedup slot.
  async deleteByIntegration(
    input: Pick<
      MetaCapiEventCreateValues,
      "workspaceId" | "channel" | "integrationId"
    >,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .delete(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.channel, input.channel),
          eq(metaCapiEventModel.integrationId, input.integrationId),
        ),
      )
  },

  /**
   * Takes the send lease: only a `pending` row whose generation equals the
   * job's. A stale job (older generation), a duplicate delivery or a concurrent
   * sweeper claims nothing.
   */
  async claimForSending(
    input: MetaCapiLeaseRef & { attempt: number },
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set(leaseValues.claim(input.claimToken))
      .where(
        claimable(
          metaCapiEventModel,
          input,
          eq(metaCapiEventModel.attempt, input.attempt),
        ),
      )
      .returning()

    return row ?? null
  },

  /** Ends a lease; a lost lease (token rotated or row moved on) makes this a no-op. */
  async finishSending(
    input: MetaCapiFinishSendingInput,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set({
        ...leaseValues.finish,
        capiStatus: input.to,
        capiSentAt: input.capiSentAt ?? null,
        capiError: input.capiError ?? null,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
      })
      .where(leaseHeldBy(metaCapiEventModel, input))
      .returning()

    return row ?? null
  },

  /**
   * Gives the lease back on the SAME generation (`sending` -> `pending`) so the
   * retry BullMQ already scheduled for this job can claim it again.
   */
  async releaseClaim(
    input: MetaCapiLeaseRef,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set(leaseValues.release)
      .where(leaseHeldBy(metaCapiEventModel, input))
      .returning()

    return row ?? null
  },

  /**
   * Stamps the moment the request to Meta is about to start, under the lease,
   * with the database clock. False when the lease is lost (nothing is sent then).
   */
  async markSendStarted(
    input: MetaCapiLeaseRef,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set(leaseValues.markStarted(metaCapiEventModel))
      .where(leaseHeldBy(metaCapiEventModel, input))
      .returning({ id: metaCapiEventModel.id })

    return row !== undefined
  },

  /**
   * Gives back a stale lease whose request never started (`sendStartedAt` is
   * unset), so the sweep can redrive it: Meta cannot have received it. Fenced by
   * the observed token. Null when the lease moved on or the request had started.
   */
  async releaseUnstartedClaim(
    input: MetaCapiLeaseRef,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set(leaseValues.release)
      .where(leaseHeldBy(metaCapiEventModel, input, { onlyUnstarted: true }))
      .returning()

    return row ?? null
  },

  /**
   * Deletes up to `limit` terminal rows of the given action sources that ended
   * before `updatedBefore`, oldest first, in one statement: the
   * batch is locked `FOR UPDATE SKIP LOCKED`, so concurrent prunes take
   * disjoint rows. A row goes only when its history row exists (the guard is in
   * the same statement) or when it is older than the raw retention, which
   * history never keeps. Reads the `MetaCapiEvent_terminal_updatedAt_idx`
   * partial index. Returns the count.
   */
  async pruneTerminal(
    input: MetaCapiPruneInput,
    tx: DatabaseClient = db,
  ): Promise<number> {
    if (input.actionSources.length === 0) {
      return 0
    }
    return await pruneTerminalWithHistory(tx, {
      table: metaCapiEventModel,
      originStore: "metaCapi",
      updatedBefore: input.updatedBefore,
      retentionBefore: input.retentionBefore,
      limit: input.limit,
      extra: sql`e."actionSource" IN (${sql.join(
        input.actionSources.map((source) => sql`${source}`),
        sql`, `,
      )})`,
    })
  },

  /**
   * Moves a `pending` row whose job is gone to the next generation (the job id
   * carries it). `expectedAttempt` makes two concurrent redrives collapse to one.
   */
  async redrive(
    input: FindWorkspaceEventInput & { expectedAttempt: number },
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set({ attempt: input.expectedAttempt + 1 })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "pending"),
          eq(metaCapiEventModel.attempt, input.expectedAttempt),
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Moves a row the sweeper deliberately skipped (blocked workspace, live job)
   * to the back of `listStranded`'s `updatedAt` order, so it cannot starve the
   * rows behind it.
   */
  async touchStranded(
    input: FindWorkspaceEventInput & { attempt: number },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(metaCapiEventModel)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "pending"),
          eq(metaCapiEventModel.attempt, input.attempt),
        ),
      )
  },

  /**
   * Candidates for the stranded-work sweeper, as two independent windows so a
   * wall of live pending rows can never push stale leases out of the batch.
   * Each window reads its own partial index (`sending` by `claimedAt`, `pending`
   * by `updatedAt`), so the `ORDER BY ... LIMIT` stops early. `updatedAt`
   * starts at `createdAt` and only moves forward, so it alone bounds a row's age.
   * `limit` applies to each window; the caller still
   * checks the BullMQ job state before redriving a pending row.
   */
  async listStranded(
    input: MetaCapiListStrandedInput,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel[]> {
    const [sending, pending] = await Promise.all([
      tx
        .select()
        .from(metaCapiEventModel)
        .where(staleLease(metaCapiEventModel, input.sendingOlderThanMs))
        .orderBy(asc(metaCapiEventModel.claimedAt))
        .limit(input.limit),
      tx
        .select()
        .from(metaCapiEventModel)
        .where(
          and(
            eq(metaCapiEventModel.capiStatus, "pending"),
            lt(metaCapiEventModel.updatedAt, input.pendingOlderThan),
          ),
        )
        .orderBy(asc(metaCapiEventModel.updatedAt))
        .limit(input.limit),
    ])

    return [...sending, ...pending]
  },

  /**
   * Moves a `failed` event back to `pending` on the next generation (the job id
   * carries it). One compare-and-swap: only a failed row inside the age window
   * and without the excluded error moves, so two concurrent retries collapse to
   * one and a double click never enqueues twice. Null when nothing moved.
   */
  async retryFailed(
    input: MetaCapiRetryInput,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .update(metaCapiEventModel)
      .set({
        capiStatus: "pending",
        attempt: sql`${metaCapiEventModel.attempt} + 1`,
        capiError: null,
        capiSentAt: null,
        claimToken: null,
        claimedAt: null,
        sendStartedAt: null,
      })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "failed"),
          gte(metaCapiEventModel.occurredAt, input.occurredNotBefore),
          or(
            isNull(metaCapiEventModel.capiError),
            ne(metaCapiEventModel.capiError, input.excludedError),
          ),
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * The ids above an event in its resend lineage (its `resendOfEventId`, that
   * event's own, and so on), nearest first, read from the working table in one
   * recursive query. Workspace-scoped and capped at `MAX_RESEND_LINEAGE_DEPTH`
   * hops; the walk stops where a row was pruned.
   */
  async listResendAncestorIds(
    input: FindWorkspaceEventInput,
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const result = await tx.execute<{ id: string }>(sql`
      WITH RECURSIVE lineage("id", "parentId", "depth") AS (
        SELECT e."id", e."resendOfEventId", 1
        FROM ${metaCapiEventModel} e
        WHERE e."id" = ${input.id} AND e."workspaceId" = ${input.workspaceId}
        UNION ALL
        SELECT p."id", p."resendOfEventId", l."depth" + 1
        FROM lineage l
        JOIN ${metaCapiEventModel} p
          ON p."id" = l."parentId" AND p."workspaceId" = ${input.workspaceId}
        WHERE l."depth" < ${MAX_RESEND_LINEAGE_DEPTH}
      )
      SELECT "parentId"::text AS "id" FROM lineage
      WHERE "parentId" IS NOT NULL
      ORDER BY "depth"
    `)

    return result.rows.map((row) => row.id)
  },

  /** How many resends the event already has (the next resend takes number + 1). */
  async countResends(
    input: FindWorkspaceEventInput,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.resendOfEventId, input.id),
        ),
      )

    return row?.total ?? 0
  },

  /**
   * The ids of the copies still in the working table that resent this event,
   * newest first (`MetaCapiEvent_resendOfEventId_idx`). Bounded: a resend takes
   * a number and `MAX_RESEND_NUMBER_ATTEMPTS` caps contention, not the count, so
   * the read is limited to the newest `limit`.
   */
  async listResendIds(
    input: FindWorkspaceEventInput & { limit: number },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: metaCapiEventModel.id })
      .from(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.resendOfEventId, input.id),
        ),
      )
      .orderBy(desc(metaCapiEventModel.id))
      .limit(input.limit)

    return rows.map((row) => row.id)
  },
}

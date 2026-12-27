import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  gte,
  inArray,
  lt,
  or,
  sql,
} from "../../client"
import type {
  AdsChangeActorKind,
  AdsChangeState,
} from "../../partials/ads-change"
import { SEND_ATTEMPTED_CODE } from "../../partials/ads-change"
import { adsChangeModel, adsChangeRequestModel } from "../../schema"
import type { AdsChangeModel, AdsChangeRequestModel } from "../../types"
import { workspaceRepository } from "../workspace/repository"

export type AdsChangeScope = {
  workspaceId: string
  actorKind: AdsChangeActorKind
  actorId: string
  procedure: string
}

export type AdsChangeRowInput = {
  rowIndex: number
  network: string
  adAccountKey: string | null
  level: string
  objectKey: string
  field: string
  expected: string | null
  target: string | null
  observed: string | null
  observedEffective?: string | null
  retryAfterSeconds?: number | null
  state: AdsChangeState
  code: string | null
  effectiveAt?: Date | null
  vendorTaskId?: string | null
  vendorRequestId?: string | null
}

export type AdsChangeListFilter = {
  workspaceId: string
  network?: string
  level?: string
  objectKey?: string
  adAccountKey?: string
  /** Fields as history stores them (a budget is `dailyBudget` and `lifetimeBudget`). */
  fields?: readonly string[]
  actorKind?: AdsChangeActorKind
  actorId?: string
  state?: AdsChangeState
  from?: Date
  to?: Date
}

export type AdsChangeListRow = AdsChangeModel &
  Pick<AdsChangeRequestModel, "actorKind" | "actorId" | "procedure">

const toValues = (
  input: { workspaceId: string; requestId: string },
  row: AdsChangeRowInput,
) => ({
  workspaceId: input.workspaceId,
  requestId: input.requestId,
  rowIndex: row.rowIndex,
  network: row.network,
  adAccountKey: row.adAccountKey,
  level: row.level,
  objectKey: row.objectKey,
  field: row.field,
  expected: row.expected,
  target: row.target,
  observed: row.observed,
  observedEffective: row.observedEffective ?? null,
  retryAfterSeconds: row.retryAfterSeconds ?? null,
  state: row.state,
  code: row.code,
  effectiveAt: row.effectiveAt ?? null,
  vendorTaskId: row.vendorTaskId ?? null,
  vendorRequestId: row.vendorRequestId ?? null,
})

/** Runs `write` under the purge fence; a workspace being purged takes no new rows: nothing is written and false comes back. */
async function withWritableWorkspace(
  workspaceId: string,
  tx: DatabaseClient,
  write: (client: DatabaseClient) => Promise<boolean>,
): Promise<boolean> {
  return await tx.transaction(async (client) => {
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        client,
      ))
    ) {
      return false
    }
    return await write(client)
  })
}

async function claimLocked(
  input: AdsChangeScope & {
    idempotencyKey: string | null
    fingerprint: string
    payload: Record<string, unknown>
  },
  tx: DatabaseClient,
): Promise<
  | { kind: "claimed"; request: AdsChangeRequestModel }
  | { kind: "existing"; request: AdsChangeRequestModel }
> {
  const [inserted] = await tx
    .insert(adsChangeRequestModel)
    .values({
      workspaceId: input.workspaceId,
      actorKind: input.actorKind,
      actorId: input.actorId,
      procedure: input.procedure,
      idempotencyKey: input.idempotencyKey,
      fingerprint: input.fingerprint,
      state: "sending",
      payload: input.payload,
    })
    .onConflictDoNothing()
    .returning()
  if (inserted) {
    return { kind: "claimed", request: inserted }
  }
  const [existing] = await tx
    .select()
    .from(adsChangeRequestModel)
    .where(
      and(
        eq(adsChangeRequestModel.workspaceId, input.workspaceId),
        eq(adsChangeRequestModel.actorKind, input.actorKind),
        eq(adsChangeRequestModel.actorId, input.actorId),
        eq(adsChangeRequestModel.procedure, input.procedure),
        input.idempotencyKey === null
          ? sql`false`
          : eq(adsChangeRequestModel.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1)
  if (!existing) {
    throw new Error(
      "AdsChangeRequest claim found neither a new nor a stored row",
    )
  }
  return { kind: "existing", request: existing }
}

export const adsChangeRepository = {
  /**
   * The durable claim of a write request, taken before anything is sent. With
   * an `idempotencyKey` the same caller scope and key claim once: a second
   * call gets `existing` (the stored row, whatever its state). Without a key
   * every call is a new request.
   */
  async claimRequest(
    input: AdsChangeScope & {
      idempotencyKey: string | null
      fingerprint: string
      payload: Record<string, unknown>
    },
    tx: DatabaseClient = db,
  ): Promise<
    | { kind: "claimed"; request: AdsChangeRequestModel }
    | { kind: "existing"; request: AdsChangeRequestModel }
    | { kind: "workspaceUnavailable" }
  > {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { kind: "workspaceUnavailable" } as const
      }
      return await claimLocked(input, client)
    })
  },

  /**
   * Stores rows an account produced, before its sends (`unknown` with code
   * `sendAttempted`: the intent) and after them. Rows only move forward: an
   * `unknown` row is replaced by a definite answer (or, if it still only says
   * `sendAttempted`, by any answer); a definite row is never replaced. What an
   * earlier row knew and the new one does not (`expected`, the account) is kept.
   * Also pushes the request's `updatedAt`, so a request that is still being
   * answered is not picked up for recovery.
   *
   * `requireOpenRequest` is for the intent rows written before a send: under
   * the request row's lock the request must still be `sending` and never taken
   * by the recovery job (`attempts` 0), so a call the recovery job took over
   * (or closed, even if a late row has reopened it) can no longer send.
   *
   * True when the rows are stored; false when nothing was written (the
   * workspace is being purged, or the request is no longer open) and the caller
   * must not send what these rows were the intent of.
   */
  async settleChanges(
    input: {
      workspaceId: string
      requestId: string
      rows: AdsChangeRowInput[]
      requireOpenRequest?: boolean
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    if (input.rows.length === 0) {
      return true
    }
    return await withWritableWorkspace(
      input.workspaceId,
      tx,
      async (client) => {
        if (input.requireOpenRequest) {
          const [open] = await client
            .select({ id: adsChangeRequestModel.id })
            .from(adsChangeRequestModel)
            .where(
              and(
                eq(adsChangeRequestModel.workspaceId, input.workspaceId),
                eq(adsChangeRequestModel.id, input.requestId),
                eq(adsChangeRequestModel.state, "sending"),
                // A request the recovery job ever took is no longer the live call's: late rows of the call reopen it, but it must never send again.
                eq(adsChangeRequestModel.attempts, 0),
              ),
            )
            .for("update")
          if (!open) {
            return false
          }
        }
        const changed = await client
          .insert(adsChangeModel)
          .values(input.rows.map((row) => toValues(input, row)))
          .onConflictDoUpdate({
            target: [adsChangeModel.requestId, adsChangeModel.rowIndex],
            set: {
              adAccountKey: sql`COALESCE(excluded."adAccountKey", ${adsChangeModel.adAccountKey})`,
              expected: sql`COALESCE(excluded."expected", ${adsChangeModel.expected})`,
              observed: sql`excluded."observed"`,
              observedEffective: sql`excluded."observedEffective"`,
              retryAfterSeconds: sql`excluded."retryAfterSeconds"`,
              state: sql`excluded."state"`,
              code: sql`excluded."code"`,
              effectiveAt: sql`excluded."effectiveAt"`,
              vendorTaskId: sql`excluded."vendorTaskId"`,
              vendorRequestId: sql`excluded."vendorRequestId"`,
              updatedAt: sql`CURRENT_TIMESTAMP`,
            },
            setWhere: sql`${adsChangeModel.state} = 'unknown' AND (excluded."state" <> 'unknown' OR ${adsChangeModel.code} = ${SEND_ATTEMPTED_CODE})`,
          })
          .returning({ id: adsChangeModel.id })
        // A row that improved after its request was answered (the live call
        // arriving after the recovery job closed it) reopens the request for
        // the recovery job, which answers it again from the better rows. An
        // open request is only kept from being taken for a while.
        await client
          .update(adsChangeRequestModel)
          .set(
            changed.length > 0
              ? {
                  state: sql`CASE WHEN ${adsChangeRequestModel.state} = 'done' THEN 'sending' ELSE ${adsChangeRequestModel.state} END`,
                  updatedAt: sql`CASE WHEN ${adsChangeRequestModel.state} = 'done' THEN CURRENT_TIMESTAMP - interval '1 day' ELSE CURRENT_TIMESTAMP END`,
                }
              : { updatedAt: sql`CURRENT_TIMESTAMP` },
          )
          .where(
            and(
              eq(adsChangeRequestModel.id, input.requestId),
              changed.length > 0
                ? undefined
                : sql`${adsChangeRequestModel.state} <> 'done'`,
            ),
          )
        return true
      },
    )
  },

  async listChangesOfRequest(
    input: { workspaceId: string; requestId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeModel[]> {
    return await tx
      .select()
      .from(adsChangeModel)
      .where(
        and(
          eq(adsChangeModel.workspaceId, input.workspaceId),
          eq(adsChangeModel.requestId, input.requestId),
        ),
      )
      .orderBy(adsChangeModel.rowIndex)
  },

  /**
   * Answers a request from its rows, under the request row's lock: whoever
   * calls (the live call, the recovery job, a second time) builds the answer
   * from the rows as they are now, so every reader sees the same one. Rows only
   * move forward, so a later call never answers worse than an earlier one.
   * Returns the answer, or null when the request is gone or `canClose` said no.
   */
  async finishRequestFromRows(
    input: {
      workspaceId: string
      id: string
      build: (rows: AdsChangeModel[]) => Record<string, unknown>
      /** Closes only when this says so (the live call leaves a request with unresolved intents to the recovery job). */
      canClose?: (rows: AdsChangeModel[]) => boolean
    },
    tx: DatabaseClient = db,
  ): Promise<Record<string, unknown> | null> {
    return await tx.transaction(async (client) => {
      const [locked] = await client
        .select({ id: adsChangeRequestModel.id })
        .from(adsChangeRequestModel)
        .where(
          and(
            eq(adsChangeRequestModel.workspaceId, input.workspaceId),
            eq(adsChangeRequestModel.id, input.id),
          ),
        )
        .for("update")
      if (!locked) {
        return null
      }
      const rows = await client
        .select()
        .from(adsChangeModel)
        .where(
          and(
            eq(adsChangeModel.workspaceId, input.workspaceId),
            eq(adsChangeModel.requestId, input.id),
          ),
        )
        .orderBy(adsChangeModel.rowIndex)
      if (input.canClose && !input.canClose(rows)) {
        return null
      }
      const result = input.build(rows)
      await client
        .update(adsChangeRequestModel)
        .set({
          state: "done",
          result,
          finishedAt: sql`COALESCE(${adsChangeRequestModel.finishedAt}, CURRENT_TIMESTAMP)`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(adsChangeRequestModel.id, input.id))
      return result
    })
  },

  /** The stored request of a caller scope and key, without claiming anything. */
  async findRequestByKey(
    input: AdsChangeScope & { idempotencyKey: string },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeRequestModel | null> {
    const [row] = await tx
      .select()
      .from(adsChangeRequestModel)
      .where(
        and(
          eq(adsChangeRequestModel.workspaceId, input.workspaceId),
          eq(adsChangeRequestModel.actorKind, input.actorKind),
          eq(adsChangeRequestModel.actorId, input.actorId),
          eq(adsChangeRequestModel.procedure, input.procedure),
          eq(adsChangeRequestModel.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Takes requests nobody has answered for `staleBefore` for the recovery job
   * (`sending`, or `recovering` by a job that died). Concurrent jobs take
   * different rows (`SKIP LOCKED`); each take counts one attempt.
   */
  async takeForRecovery(
    input: { staleBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeRequestModel[]> {
    const taken = await tx.execute<{ id: string }>(sql`
      UPDATE ${adsChangeRequestModel}
      SET "state" = 'recovering', "attempts" = "attempts" + 1, "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" IN (
        SELECT "id" FROM ${adsChangeRequestModel}
        WHERE "state" IN ('sending', 'recovering') AND "updatedAt" < ${input.staleBefore.toISOString()}::timestamptz
        ORDER BY "updatedAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    const ids = taken.rows.map((row) => row.id)
    if (ids.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(adsChangeRequestModel)
      .where(inArray(adsChangeRequestModel.id, ids))
  },

  /**
   * Takes the changes the network accepted and applies later, whose time has
   * come (`effectiveAt` passed, or none: a task to poll) and that nobody looked
   * at for `minPollMs`: stamps them (`updatedAt` is the time of the last look,
   * so one change is looked at once per interval, never by two runs at once).
   * Never touches a change that already has a final state.
   */
  async takeAcceptedDue(
    input: { now: Date; minPollMs: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeModel[]> {
    const now = input.now.toISOString()
    const taken = await tx.execute<{ id: string }>(sql`
      UPDATE ${adsChangeModel}
      SET "updatedAt" = ${now}::timestamptz
      WHERE "id" IN (
        SELECT "id" FROM ${adsChangeModel}
        WHERE "state" = 'accepted'
          AND ("effectiveAt" IS NULL OR "effectiveAt" <= ${now}::timestamptz)
          AND "updatedAt" <= ${now}::timestamptz - (${input.minPollMs} * interval '1 millisecond')
        ORDER BY "updatedAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    const ids = taken.rows.map((row) => row.id)
    if (ids.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(adsChangeModel)
      .where(inArray(adsChangeModel.id, ids))
  },

  /** The change on this object's field that the network accepted, or whose send was attempted and not answered yet (null when none): a second change must wait for it. */
  async findPendingScheduled(
    input: {
      workspaceId: string
      network: string
      objectKey: string
      field: string
    },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeModel | null> {
    const [row] = await tx
      .select()
      .from(adsChangeModel)
      .where(
        and(
          eq(adsChangeModel.workspaceId, input.workspaceId),
          eq(adsChangeModel.network, input.network),
          eq(adsChangeModel.objectKey, input.objectKey),
          eq(adsChangeModel.field, input.field),
          or(
            eq(adsChangeModel.state, "accepted"),
            and(
              eq(adsChangeModel.state, "unknown"),
              eq(adsChangeModel.code, SEND_ATTEMPTED_CODE),
            ),
          ),
        ),
      )
      .orderBy(desc(adsChangeModel.id))
      .limit(1)
    return row ?? null
  },

  /**
   * Moves an `accepted` change to its final state (`applied`, `rejected` or
   * `unknown`). Only an `accepted` row that nobody took again since
   * `claimedAt` moves, so a late or stale answer never undoes a newer one; a
   * workspace being purged takes no write. True when it moved.
   */
  async settleAcceptedChange(
    input: {
      workspaceId: string
      id: string
      state: Extract<AdsChangeState, "applied" | "rejected" | "unknown">
      code: string | null
      observed: string | null
      /** The `updatedAt` the change had when it was taken: a later look took it again, so this answer is stale and is dropped. */
      claimedAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    return await withWritableWorkspace(
      input.workspaceId,
      tx,
      async (client) => {
        const moved = await client
          .update(adsChangeModel)
          .set({
            state: input.state,
            code: input.code,
            observed: input.observed,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(
            and(
              eq(adsChangeModel.workspaceId, input.workspaceId),
              eq(adsChangeModel.id, input.id),
              eq(adsChangeModel.state, "accepted"),
              eq(adsChangeModel.updatedAt, input.claimedAt),
            ),
          )
          .returning({ id: adsChangeModel.id })
        return moved.length > 0
      },
    )
  },

  /** Puts a taken request back to `sending` (a read failed: try again after the stale window), keeping its attempts. */
  async releaseForRetry(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(adsChangeRequestModel)
      .set({ state: "sending", updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(
        and(
          eq(adsChangeRequestModel.workspaceId, input.workspaceId),
          eq(adsChangeRequestModel.id, input.id),
          eq(adsChangeRequestModel.state, "recovering"),
        ),
      )
  },

  /**
   * The first change of an object's field made at or after `since` that was
   * sent or may have been (not refused, not a no-op): its `expected` is what the
   * object held at the start of the window, which the spend guard rail compares
   * a new value with (repeated small increases). Null when none.
   */
  async findFirstSentSince(
    input: {
      workspaceId: string
      network: string
      objectKey: string
      field: string
      since: Date
    },
    tx: DatabaseClient = db,
  ): Promise<{ expected: string | null } | null> {
    const [row] = await tx
      .select({ expected: adsChangeModel.expected })
      .from(adsChangeModel)
      .where(
        and(
          eq(adsChangeModel.workspaceId, input.workspaceId),
          eq(adsChangeModel.network, input.network),
          eq(adsChangeModel.objectKey, input.objectKey),
          eq(adsChangeModel.field, input.field),
          gte(adsChangeModel.createdAt, input.since),
          sql`${adsChangeModel.state} <> 'rejected'`,
          sql`${adsChangeModel.code} IS DISTINCT FROM 'alreadyAtTarget'`,
        ),
      )
      .orderBy(asc(adsChangeModel.id))
      .limit(1)
    return row ?? null
  },

  /** One page, newest first, by keyset on the id: ids are time-ordered snowflakes, unique, and served by the (workspaceId, id) index. */
  async listChanges(
    input: AdsChangeListFilter & {
      limit: number
      after?: { id: string }
    },
    tx: DatabaseClient = db,
  ): Promise<AdsChangeListRow[]> {
    const rows = await tx
      .select({
        change: adsChangeModel,
        actorKind: adsChangeRequestModel.actorKind,
        actorId: adsChangeRequestModel.actorId,
        procedure: adsChangeRequestModel.procedure,
      })
      .from(adsChangeModel)
      .innerJoin(
        adsChangeRequestModel,
        eq(adsChangeRequestModel.id, adsChangeModel.requestId),
      )
      .where(
        and(
          eq(adsChangeModel.workspaceId, input.workspaceId),
          input.network === undefined
            ? undefined
            : eq(adsChangeModel.network, input.network),
          input.level === undefined
            ? undefined
            : eq(adsChangeModel.level, input.level),
          input.objectKey === undefined
            ? undefined
            : eq(adsChangeModel.objectKey, input.objectKey),
          input.adAccountKey === undefined
            ? undefined
            : eq(adsChangeModel.adAccountKey, input.adAccountKey),
          input.fields === undefined
            ? undefined
            : inArray(adsChangeModel.field, [...input.fields]),
          input.actorKind === undefined
            ? undefined
            : eq(adsChangeRequestModel.actorKind, input.actorKind),
          input.actorId === undefined
            ? undefined
            : eq(adsChangeRequestModel.actorId, input.actorId),
          input.state === undefined
            ? undefined
            : eq(adsChangeModel.state, input.state),
          input.from === undefined
            ? undefined
            : gte(adsChangeModel.createdAt, input.from),
          input.to === undefined
            ? undefined
            : lt(adsChangeModel.createdAt, input.to),
          input.after === undefined
            ? undefined
            : sql`${adsChangeModel.id} < ${input.after.id}::bigint`,
        ),
      )
      .orderBy(desc(adsChangeModel.id))
      .limit(input.limit)
    return rows.map((row) => ({
      ...row.change,
      actorKind: row.actorKind,
      actorId: row.actorId,
      procedure: row.procedure,
    }))
  },

  /**
   * Deletes up to `limit` answered requests finished more than `months`
   * calendar months before `now` (PostgreSQL clamps a month end: 31 March
   * minus one month is the end of February); their
   * changes go with them (cascade, at most `limit` x 50 rows). Returns how
   * many requests were deleted.
   */
  async deleteExpired(
    input: { now: Date; months: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const deleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM ${adsChangeRequestModel}
      WHERE "id" IN (
        SELECT "id" FROM ${adsChangeRequestModel}
        WHERE "finishedAt" IS NOT NULL AND "finishedAt" < ${input.now.toISOString()}::timestamptz - make_interval(months => ${input.months}::int)
        ORDER BY "finishedAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    return deleted.rows.length
  },
}

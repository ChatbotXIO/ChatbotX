import { and, asc, type DatabaseClient, db, eq, lt } from "../../client"
import type { MetaCapiStatus } from "../../schema"
import { metaCapiEventModel } from "../../schema"
import type { MetaCapiEventModel } from "../../types"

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
}

export type MetaCapiListStrandedInput = {
  /** `pending` rows untouched since before this are candidates. */
  pendingOlderThan: Date
  /** `sending` rows claimed before this belong to a crashed worker. */
  sendingOlderThan: Date
  /** Applies to each of the two windows. */
  limit: number
}

export const metaCapiEventRepository = {
  async insertIgnoreDuplicate(
    values: MetaCapiEventCreateValues,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiEventModel | null> {
    const [row] = await tx
      .insert(metaCapiEventModel)
      .values(values)
      .onConflictDoNothing({
        target: [
          metaCapiEventModel.workspaceId,
          metaCapiEventModel.channel,
          metaCapiEventModel.sourceKey,
        ],
      })
      .returning()

    return row ?? null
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
      .set({
        capiStatus: "sending",
        claimToken: input.claimToken,
        claimedAt: new Date(),
      })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "pending"),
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
        capiStatus: input.to,
        capiSentAt: input.capiSentAt ?? null,
        capiError: input.capiError ?? null,
        claimToken: null,
        claimedAt: null,
      })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "sending"),
          eq(metaCapiEventModel.claimToken, input.claimToken),
        ),
      )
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
      .set({ capiStatus: "pending", claimToken: null, claimedAt: null })
      .where(
        and(
          eq(metaCapiEventModel.id, input.id),
          eq(metaCapiEventModel.workspaceId, input.workspaceId),
          eq(metaCapiEventModel.capiStatus, "sending"),
          eq(metaCapiEventModel.claimToken, input.claimToken),
        ),
      )
      .returning()

    return row ?? null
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
        .where(
          and(
            eq(metaCapiEventModel.capiStatus, "sending"),
            lt(metaCapiEventModel.claimedAt, input.sendingOlderThan),
          ),
        )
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
}

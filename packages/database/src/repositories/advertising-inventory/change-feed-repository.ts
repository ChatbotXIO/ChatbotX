import { and, type DatabaseClient, db, eq, isNotNull, sql } from "../../client"
import type {
  AdvertisingSyncErrorCategory,
  AdvertisingSyncWaitReason,
} from "../../partials"
import {
  advertisingAccountModel,
  advertisingChangeFeedModel,
  advertisingSyncStateModel,
} from "../../schema"

/*
 * The Google `change_status` accelerator's state (plan `ads-stage-2-sync-alerts-plan.md`
 * §5 PR 4). Same claim shape as the inventory pass: a poll is queued under a
 * token, only the job carrying it can take the run, every later write is fenced
 * by the claim token. The inventory itself is written by
 * `advertisingSyncRepository.applyTargetedInventory`, which checks this claim
 * and the inventory pass's generation in one transaction.
 */

export type QueuedChangePoll = {
  id: string
  workspaceId: string
  advertisingAccountId: string
  queueToken: string
}

export type ClaimedChangePoll = {
  workspaceId: string
  advertisingAccountId: string
  claimToken: string
  now: Date
}

/** A feed row the worker owns: token on the row and running. */
export const ownedChangePollCondition = (poll: ClaimedChangePoll) =>
  and(
    eq(
      advertisingChangeFeedModel.advertisingAccountId,
      poll.advertisingAccountId,
    ),
    eq(advertisingChangeFeedModel.claimToken, poll.claimToken),
    eq(advertisingChangeFeedModel.status, "running"),
  )

export type ChangePollOutcome =
  | {
      kind: "success"
      /** The end of the window that was applied (or covered by a reconcile request). */
      completedThrough: Date
      foundChanges: boolean
      pollIntervalMinutes: number
      nextPollAt: Date
    }
  | {
      /** A closed gate or a busy full pass: nothing failed, the window is read again. */
      kind: "later"
      nextPollAt: Date
      waitReason: AdvertisingSyncWaitReason | null
    }
  | {
      kind: "failure"
      category: AdvertisingSyncErrorCategory
      nextPollAt: Date
    }
  | {
      /** The poll has no work now (no credential, interval beyond the schedule): look again later. */
      kind: "idle"
      pollIntervalMinutes: number
      nextPollAt: Date
    }

/** What the inventory pass of the account looks like, read before a poll's first request. */
export type InventoryGate = {
  status: "idle" | "queued" | "running"
  generation: number
  cadenceMinutes: number | null
  lastAttemptAt: Date | null
  lastSuccessAt: Date | null
  lastErrorCategory: AdvertisingSyncErrorCategory | null
}

const toIdleFields = (now: Date) => ({
  status: "idle" as const,
  claimToken: null,
  lastHeartbeatAt: null,
  updatedAt: now,
})

export const advertisingChangeFeedRepository = {
  /**
   * Creates the feed row of every active Google account whose inventory has
   * a clean finished pass (idle, no error, and the latest claimed pass is the
   * one that succeeded: a pass claimed after the last success and never
   * finished does not count): its watermark starts at
   * the moment that pass was claimed (it read after it), so everything before is
   * in the inventory. Fenced against a workspace purge.
   */
  async seedMissing(
    input: { limit: number; now: Date },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await tx.transaction(async (client) => {
      const seedable = await client.execute<{
        workspaceId: string
        advertisingAccountId: string
        completedThrough: Date
      }>(sql`
        SELECT a."workspaceId"::text AS "workspaceId",
               a."id"::text AS "advertisingAccountId",
               s."lastAttemptAt" AS "completedThrough"
        FROM "AdvertisingAccount" a
        JOIN "Workspace" w ON w."id" = a."workspaceId" AND w."purgeStartedAt" IS NULL
        JOIN "AdvertisingSyncState" s
          ON s."advertisingAccountId" = a."id" AND s."kind" = 'inventory'
        WHERE a."network" = 'google'
          AND a."lifecycle" = 'active'
          AND a."tombstonedAt" IS NULL
          AND s."status" = 'idle'
          AND s."lastSuccessAt" IS NOT NULL
          AND s."lastAttemptAt" IS NOT NULL
          AND s."lastSuccessAt" >= s."lastAttemptAt"
          AND s."lastErrorCategory" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "AdvertisingChangeFeed" f WHERE f."advertisingAccountId" = a."id"
          )
        ORDER BY a."id"
        LIMIT ${input.limit}
        FOR KEY SHARE OF w
      `)
      if (seedable.rows.length === 0) {
        return 0
      }
      const inserted = await client
        .insert(advertisingChangeFeedModel)
        .values(
          seedable.rows.map((row) => ({
            workspaceId: row.workspaceId,
            advertisingAccountId: row.advertisingAccountId,
            completedThrough: new Date(row.completedThrough),
            nextPollAt: input.now,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: advertisingChangeFeedModel.id })
      return inserted.length
    })
  },

  /**
   * The scanner's step: moves due rows to queued under a fresh token, takes
   * stalled running ones over, and returns expired queued ones under their OWN
   * token (the caller re-adds the same queue job, as the inventory scan does).
   * A due row whose account cannot be read now (not active, tombstoned) is
   * pushed an hour out so the due index does not keep returning it.
   */
  async queueDue(
    input: {
      batchSize: number
      now: Date
      queuedUntil: Date
      stalledBefore: Date
      recheckAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<QueuedChangePoll[]> {
    return await tx.transaction(async (client) => {
      const selectDue = (
        condition: ReturnType<typeof and>,
        orderColumn:
          | typeof advertisingChangeFeedModel.nextPollAt
          | typeof advertisingChangeFeedModel.queueExpiresAt
          | typeof advertisingChangeFeedModel.lastHeartbeatAt,
      ) =>
        client
          .select({
            id: advertisingChangeFeedModel.id,
            workspaceId: advertisingChangeFeedModel.workspaceId,
            advertisingAccountId:
              advertisingChangeFeedModel.advertisingAccountId,
            queueToken: advertisingChangeFeedModel.queueToken,
            isReadable: sql<boolean>`(${advertisingAccountModel.lifecycle} = 'active' AND ${advertisingAccountModel.tombstonedAt} IS NULL)`,
          })
          .from(advertisingChangeFeedModel)
          .innerJoin(
            advertisingAccountModel,
            eq(
              advertisingAccountModel.id,
              advertisingChangeFeedModel.advertisingAccountId,
            ),
          )
          .where(condition)
          .orderBy(orderColumn, advertisingChangeFeedModel.id)
          .limit(input.batchSize)
          .for("update", { skipLocked: true, of: advertisingChangeFeedModel })
      const [dueRows, expiredQueuedRows, stalledRows] = await Promise.all([
        selectDue(
          and(
            eq(advertisingChangeFeedModel.status, "idle"),
            sql`${advertisingChangeFeedModel.nextPollAt} <= ${input.now}`,
          ),
          advertisingChangeFeedModel.nextPollAt,
        ),
        selectDue(
          and(
            eq(advertisingChangeFeedModel.status, "queued"),
            sql`${advertisingChangeFeedModel.queueExpiresAt} <= ${input.now}`,
          ),
          advertisingChangeFeedModel.queueExpiresAt,
        ),
        selectDue(
          and(
            eq(advertisingChangeFeedModel.status, "running"),
            sql`${advertisingChangeFeedModel.lastHeartbeatAt} <= ${input.stalledBefore}`,
          ),
          advertisingChangeFeedModel.lastHeartbeatAt,
        ),
      ])
      const queuedPolls: QueuedChangePoll[] = []
      for (const row of [...dueRows, ...stalledRows]) {
        if (!row.isReadable) {
          await client
            .update(advertisingChangeFeedModel)
            .set({
              ...toIdleFields(input.now),
              nextPollAt: input.recheckAt,
              queueToken: null,
              queueExpiresAt: null,
            })
            .where(eq(advertisingChangeFeedModel.id, row.id))
          continue
        }
        const queueToken = crypto.randomUUID()
        await client
          .update(advertisingChangeFeedModel)
          .set({
            status: "queued",
            queueToken,
            queueExpiresAt: input.queuedUntil,
            claimToken: null,
            updatedAt: input.now,
          })
          .where(eq(advertisingChangeFeedModel.id, row.id))
        queuedPolls.push({
          id: row.id,
          workspaceId: row.workspaceId,
          advertisingAccountId: row.advertisingAccountId,
          queueToken,
        })
      }
      for (const row of expiredQueuedRows) {
        await client
          .update(advertisingChangeFeedModel)
          .set({ queueExpiresAt: input.queuedUntil, updatedAt: input.now })
          .where(eq(advertisingChangeFeedModel.id, row.id))
        if (row.queueToken) {
          queuedPolls.push({
            id: row.id,
            workspaceId: row.workspaceId,
            advertisingAccountId: row.advertisingAccountId,
            queueToken: row.queueToken,
          })
        }
      }
      return queuedPolls
    })
  },

  /** Takes the run: only the poll queued under THIS token (a late or duplicate job carries another one). */
  async claimRun(
    input: {
      advertisingAccountId: string
      queueToken: string
      claimToken: string
      now: Date
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(advertisingChangeFeedModel)
      .set({
        status: "running",
        claimToken: input.claimToken,
        queueToken: null,
        queueExpiresAt: null,
        lastHeartbeatAt: input.now,
        attempts: sql`${advertisingChangeFeedModel.attempts} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(
            advertisingChangeFeedModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          eq(advertisingChangeFeedModel.status, "queued"),
          eq(advertisingChangeFeedModel.queueToken, input.queueToken),
        ),
      )
      .returning({
        completedThrough: advertisingChangeFeedModel.completedThrough,
        pollIntervalMinutes: advertisingChangeFeedModel.pollIntervalMinutes,
        reconcileAfterGeneration:
          advertisingChangeFeedModel.reconcileAfterGeneration,
        attempts: advertisingChangeFeedModel.attempts,
      })
    return row ?? null
  },

  async heartbeat(
    input: ClaimedChangePoll,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingChangeFeedModel)
      .set({ lastHeartbeatAt: input.now })
      .where(ownedChangePollCondition(input))
      .returning({ id: advertisingChangeFeedModel.id })
    return rows.length > 0
  },

  /** What the account's inventory pass is doing, with the generation a targeted write is fenced by. Null: no inventory state yet. */
  async readInventoryGate(
    input: { advertisingAccountId: string },
    tx: DatabaseClient = db,
  ): Promise<InventoryGate | null> {
    const [row] = await tx
      .select({
        status: advertisingSyncStateModel.status,
        generation: advertisingSyncStateModel.currentGeneration,
        cadenceMinutes: advertisingSyncStateModel.cadenceMinutes,
        lastAttemptAt: advertisingSyncStateModel.lastAttemptAt,
        lastSuccessAt: advertisingSyncStateModel.lastSuccessAt,
        lastErrorCategory: advertisingSyncStateModel.lastErrorCategory,
      })
      .from(advertisingSyncStateModel)
      .where(
        and(
          eq(
            advertisingSyncStateModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          eq(advertisingSyncStateModel.kind, "inventory"),
        ),
      )
    return row ?? null
  },

  /**
   * A window could not be applied exactly (a cut list, a child without its
   * parent): a COMPLETE inventory pass that starts from now covers it. Records
   * the demand and makes a waiting pass due now, in one transaction fenced by
   * the claim. A pass that started before the window's first request has a
   * generation at or below the recorded one and can not satisfy it. A parked pass (no cadence) stays parked: the demand waits.
   */
  async requestReconcile(
    input: ClaimedChangePoll & {
      /** The inventory generation read before the window's first request: a pass above it starts after the window and covers it. */
      afterGeneration: number
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    return await tx.transaction(async (client) => {
      const [ownedRow] = await client
        .select({ id: advertisingChangeFeedModel.id })
        .from(advertisingChangeFeedModel)
        .where(ownedChangePollCondition(input))
        .for("update")
      if (!ownedRow) {
        return false
      }
      await client
        .update(advertisingSyncStateModel)
        .set({
          nextSyncAt: sql`CASE WHEN ${advertisingSyncStateModel.status} = 'idle' AND ${advertisingSyncStateModel.cadenceMinutes} IS NOT NULL THEN LEAST(COALESCE(${advertisingSyncStateModel.nextSyncAt}, ${input.now}), ${input.now}) ELSE ${advertisingSyncStateModel.nextSyncAt} END`,
        })
        .where(
          and(
            eq(
              advertisingSyncStateModel.advertisingAccountId,
              input.advertisingAccountId,
            ),
            eq(advertisingSyncStateModel.kind, "inventory"),
          ),
        )
      await client
        .update(advertisingChangeFeedModel)
        .set({
          reconcileAfterGeneration: sql`GREATEST(COALESCE(${advertisingChangeFeedModel.reconcileAfterGeneration}, 0), ${input.afterGeneration})`,
          updatedAt: input.now,
        })
        .where(eq(advertisingChangeFeedModel.id, ownedRow.id))
      return true
    })
  },

  /** Drops the reconcile demand once a complete pass covered it (the caller checked the gate). */
  async clearReconcile(
    input: ClaimedChangePoll,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingChangeFeedModel)
      .set({ reconcileAfterGeneration: null, updatedAt: input.now })
      .where(
        and(
          ownedChangePollCondition(input),
          isNotNull(advertisingChangeFeedModel.reconcileAfterGeneration),
        ),
      )
      .returning({ id: advertisingChangeFeedModel.id })
    return rows.length > 0
  },

  /** Ends a poll the worker still owns; false when it was taken over (a stale worker writes nothing). */
  async settleRun(
    input: ClaimedChangePoll & { outcome: ChangePollOutcome },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const { outcome } = input
    const update = (() => {
      switch (outcome.kind) {
        case "success":
          return {
            ...toIdleFields(input.now),
            attempts: 0,
            completedThrough: outcome.completedThrough,
            lastPolledAt: input.now,
            ...(outcome.foundChanges ? { lastChangeAt: input.now } : {}),
            pollIntervalMinutes: outcome.pollIntervalMinutes,
            nextPollAt: outcome.nextPollAt,
            lastErrorCategory: null,
            waitReason: null,
          }
        case "later":
          return {
            ...toIdleFields(input.now),
            nextPollAt: outcome.nextPollAt,
            waitReason: outcome.waitReason,
            lastErrorCategory: outcome.waitReason
              ? ("throttled" as const)
              : null,
          }
        case "failure":
          return {
            ...toIdleFields(input.now),
            nextPollAt: outcome.nextPollAt,
            waitReason: null,
            lastErrorCategory: outcome.category,
          }
        case "idle":
          return {
            ...toIdleFields(input.now),
            attempts: 0,
            pollIntervalMinutes: outcome.pollIntervalMinutes,
            nextPollAt: outcome.nextPollAt,
            waitReason: null,
          }
        default:
          return outcome satisfies never
      }
    })()
    const rows = await tx
      .update(advertisingChangeFeedModel)
      .set(update)
      .where(ownedChangePollCondition(input))
      .returning({ id: advertisingChangeFeedModel.id })
    return rows.length > 0
  },
}

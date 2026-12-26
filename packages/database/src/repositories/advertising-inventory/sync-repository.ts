import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "../../client"
import type {
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
  AdvertisingSyncKind,
  AdvertisingSyncWaitReason,
} from "../../partials"
import {
  adsAdOwnershipModel,
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
  advertisingChangeFeedModel,
  advertisingSyncJobModel,
  advertisingSyncStateModel,
} from "../../schema"
import { workspaceRepository } from "../workspace/repository"
import {
  type ClaimedChangePoll,
  ownedChangePollCondition,
} from "./change-feed-repository"
import { advertisingInsightRepository } from "./insight-repository"
import { type ClaimedRun, ownedRunCondition } from "./owned-run"
import {
  INVENTORY_UPSERT_BATCH_SIZE,
  type InventoryAdRow,
  type InventoryAdSetRow,
  type InventoryCampaignRow,
  TOMBSTONE_MIN_GAP_MS,
} from "./repository"
import { splitIntoBatches } from "./split-into-batches"

/** Days of stored buckets one account-deletion slice removes per table (bounded; the next call continues). */
const ACCOUNT_INSIGHT_SLICE_DAYS = 14

/** Everything that points at an account, children before parents (the order the cascade would take). */
const ACCOUNT_LEAF_TABLES = [
  "AdvertisingSyncJob",
  "AdvertisingSyncState",
  "AdvertisingChangeFeed",
  "AdvertisingAccountAccess",
] as const

const ACCOUNT_DEPENDENT_TABLES = [
  "AdvertisingAd",
  "AdvertisingAdSet",
  "AdvertisingCampaign",
  ...ACCOUNT_LEAF_TABLES,
] as const

/** SQL: the row `t` has no ad left under it (`parentColumn` names the parent on `AdvertisingAd`). */
const noChildAdsCondition = (parentColumn: string) =>
  sql.raw(
    `NOT EXISTS (SELECT 1 FROM "AdvertisingAd" c WHERE c."advertisingAccountId" = t."advertisingAccountId" AND c."${parentColumn}" = t."id")`,
  )
const noChildAdSetsCondition = () =>
  sql.raw(
    `NOT EXISTS (SELECT 1 FROM "AdvertisingAdSet" c WHERE c."advertisingAccountId" = t."advertisingAccountId" AND c."advertisingCampaignId" = t."id")`,
  )

/**
 * Entity tables children first, each with the condition under which a row may
 * be deleted: only a row with no child left. A parent delete cascades, so it
 * must never run while children remain (past the batch limit, past the
 * children's retention, or locked by a writer).
 */
const buildEntityCleanupSteps = () => [
  { table: advertisingAdModel, childless: sql`TRUE` },
  {
    table: advertisingAdSetModel,
    childless: noChildAdsCondition("advertisingAdSetId"),
  },
  {
    table: advertisingCampaignModel,
    childless: sql`${noChildAdSetsCondition()} AND ${noChildAdsCondition("advertisingCampaignId")}`,
  },
]

/** What is common to the three entity tables' conflict update. */
const entityConflictUpdate = (now: Date, generation: number) => ({
  name: sql`excluded."name"`,
  configuredStatus: sql`excluded."configuredStatus"`,
  effectiveStatus: sql`excluded."effectiveStatus"`,
  status: sql`excluded."status"`,
  providerStatus: sql`excluded."providerStatus"`,
  statusReasons: sql`excluded."statusReasons"`,
  reviewStatus: sql`excluded."reviewStatus"`,
  lastSeenAt: now,
  lastSeenGeneration: generation,
  firstMissedAt: null,
  tombstonedAt: null,
  updatedAt: now,
})

const budgetConflictUpdate = () => ({
  dailyBudget: sql`excluded."dailyBudget"`,
  lifetimeBudget: sql`excluded."lifetimeBudget"`,
  spendCap: sql`excluded."spendCap"`,
  budgetCurrency: sql`excluded."budgetCurrency"`,
  startAt: sql`excluded."startAt"`,
  endAt: sql`excluded."endAt"`,
})

export type InventoryPassInput = ClaimedRun & {
  /** True only when every edge was read to its end by a source that still had access. */
  isComplete: boolean
  campaigns: readonly InventoryCampaignRow[]
  adSets: readonly InventoryAdSetRow[]
  ads: readonly InventoryAdRow[]
}

/** What the upserts read of a pass: the clock, the generation they stamp, and the rows. */
type UpsertRows = Pick<
  InventoryPassInput,
  "now" | "generation" | "campaigns" | "adSets" | "ads"
>

export type TargetedInventoryInput = ClaimedChangePoll & {
  /** The inventory pass generation read BEFORE the first remote read: the write is refused when it moved. */
  expectedGeneration: number
  campaigns: readonly InventoryCampaignRow[]
  adSets: readonly InventoryAdSetRow[]
  ads: readonly InventoryAdRow[]
  /** Resources Google reported REMOVED: only these rows are marked deleted (their children are re-read like any other). */
  removed: { campaignKeys: string[]; adSetKeys: string[]; adKeys: string[] }
}

export type TargetedInventoryResult =
  | { applied: true; unresolvedCount: number }
  | { applied: false; reason: "notOwner" | "fullPassActive" | "purging" }

export type InventoryPassResult =
  | { applied: true; tombstonedCount: number }
  | { applied: false }

export type CreateSyncJobInput = {
  workspaceId: string
  advertisingAccountId: string
  requestedBy: string | null
}

/** What a manual "sync now" found. The job exists in the same transaction as the queue token it waits for. */
export type RequestPassResult =
  | { kind: "queued" | "joined"; queueToken: string; jobId: string }
  | { kind: "running" }
  | { kind: "cooldown"; retryAfterSeconds: number }
  | { kind: "notSyncable" }

/** One slice of an account's deletion: whether the account is gone, and how many rows this call removed. */
export type AccountSliceResult = { gone: boolean; deleted: number }

export type CancelJobResult =
  | { kind: "notFound" }
  | { kind: "finished" }
  /** `removedToken` is the queued pass this cancel stopped (its queue job should be removed); null when other jobs still wait for it or none was queued. */
  | { kind: "cancelled"; removedToken: string | null }

/** What a pass that read the account stores; `cadenceMinutes` null waits for budget. */
type ReadOutcome = {
  objectCount: number
  nextSyncAt: Date | null
  cadenceMinutes: number | null
}

/** How a run ended. `later` is a closed gate (budget, kill switch, throttle): nothing failed. */
export type RunOutcome =
  | ({ kind: "success" } & ReadOutcome)
  | ({ kind: "partial" } & ReadOutcome)
  | {
      kind: "failure"
      category: AdvertisingSyncErrorCategory
      nextSyncAt: Date
    }
  | {
      kind: "later"
      nextSyncAt: Date
      waitReason: AdvertisingSyncWaitReason | null
    }

export type SyncJobSettlement =
  /** The pass was only postponed (a closed gate): the jobs wait for the next one. */
  | { status: "requeued" }
  | { status: "succeeded"; objectCount: number }
  | {
      status: "failed"
      errorCategory: AdvertisingSyncErrorCategory
      objectCount?: number
    }
  | null

export type QueuedPass = {
  id: string
  workspaceId: string
  advertisingAccountId: string
  kind: AdvertisingSyncKind
  queueToken: string
}

const OPEN_JOB_STATUSES = ["queued", "running"] as const

/** Waiting jobs (postponed by a closed gate, or asked before the pass) follow the account's new queued pass: demand is always tied to the CURRENT token. */
const adoptWaitingJobs = async (
  client: DatabaseClient,
  account: { workspaceId: string; advertisingAccountId: string },
  queueToken: string,
) => {
  await client
    .update(advertisingSyncJobModel)
    .set({ queueToken })
    .where(
      and(
        eq(advertisingSyncJobModel.workspaceId, account.workspaceId),
        eq(
          advertisingSyncJobModel.advertisingAccountId,
          account.advertisingAccountId,
        ),
        eq(advertisingSyncJobModel.status, "queued"),
        or(
          isNull(advertisingSyncJobModel.queueToken),
          ne(advertisingSyncJobModel.queueToken, queueToken),
        ),
      ),
    )
}

const toSqlIdList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )

export const advertisingSyncRepository = {
  /**
   * The scanner's one query. A waiting row past its time, a queued pass whose
   * job vanished (same token, later expiry) and a running pass whose owner
   * stopped (a NEW token, so the stalled worker's job can no longer claim and
   * its writes are fenced out) are queued. Rows are locked `SKIP LOCKED`.
   * The caller re-adds the queue job of every row; for a pass queued again
   * under the same token it must revive a job BullMQ still keeps in a
   * terminal state (see `adsSyncService.scan`).
   */
  async queueDue(
    input: {
      batchSize: number
      now: Date
      queuedUntil: Date
      stalledBefore: Date
    },
    tx: DatabaseClient = db,
  ): Promise<QueuedPass[]> {
    return await tx.transaction(async (client) => {
      const selectDueStates = (
        condition: ReturnType<typeof and>,
        orderColumn: typeof advertisingSyncStateModel.nextSyncAt,
      ) =>
        client
          .select({
            id: advertisingSyncStateModel.id,
            workspaceId: advertisingSyncStateModel.workspaceId,
            advertisingAccountId:
              advertisingSyncStateModel.advertisingAccountId,
            kind: advertisingSyncStateModel.kind,
            queueToken: advertisingSyncStateModel.queueToken,
          })
          .from(advertisingSyncStateModel)
          .where(condition)
          .orderBy(orderColumn, advertisingSyncStateModel.id)
          .limit(input.batchSize)
          .for("update", { skipLocked: true })
      const [dueIdleStates, expiredQueuedStates, stalledRunningStates] =
        await Promise.all([
          selectDueStates(
            and(
              eq(advertisingSyncStateModel.status, "idle"),
              lte(advertisingSyncStateModel.nextSyncAt, input.now),
            ),
            advertisingSyncStateModel.nextSyncAt,
          ),
          selectDueStates(
            and(
              eq(advertisingSyncStateModel.status, "queued"),
              lte(advertisingSyncStateModel.queueExpiresAt, input.now),
            ),
            advertisingSyncStateModel.queueExpiresAt,
          ),
          selectDueStates(
            and(
              eq(advertisingSyncStateModel.status, "running"),
              lte(
                advertisingSyncStateModel.lastHeartbeatAt,
                input.stalledBefore,
              ),
            ),
            advertisingSyncStateModel.lastHeartbeatAt,
          ),
        ])
      const queuedPasses: QueuedPass[] = []
      for (const row of [...dueIdleStates, ...stalledRunningStates]) {
        const queueToken = crypto.randomUUID()
        await client
          .update(advertisingSyncStateModel)
          .set({
            status: "queued",
            queueToken,
            queueExpiresAt: input.queuedUntil,
            claimToken: null,
            updatedAt: input.now,
          })
          .where(eq(advertisingSyncStateModel.id, row.id))
        // Async jobs ask for an inventory pass only: another kind's pass never takes them over.
        if (row.kind === "inventory") {
          await adoptWaitingJobs(client, row, queueToken)
        }
        queuedPasses.push({ ...row, queueToken })
      }
      for (const row of expiredQueuedStates) {
        await client
          .update(advertisingSyncStateModel)
          .set({ queueExpiresAt: input.queuedUntil, updatedAt: input.now })
          .where(eq(advertisingSyncStateModel.id, row.id))
        if (row.queueToken) {
          queuedPasses.push({ ...row, queueToken: row.queueToken })
        }
      }
      return queuedPasses
    })
  },

  /**
   * Takes the run: only the pass that is queued under THIS token (a duplicate,
   * late or superseded job carries another token or none), bumping the
   * generation. The winner gets the new generation.
   */
  async claimRun(
    input: {
      advertisingAccountId: string
      /** The inventory's unless said. */
      kind?: AdvertisingSyncKind
      queueToken: string
      claimToken: string
      now: Date
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(advertisingSyncStateModel)
      .set({
        status: "running",
        claimToken: input.claimToken,
        queueToken: null,
        queueExpiresAt: null,
        lastHeartbeatAt: input.now,
        lastAttemptAt: input.now,
        attempts: sql`${advertisingSyncStateModel.attempts} + 1`,
        currentGeneration: sql`${advertisingSyncStateModel.currentGeneration} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(
            advertisingSyncStateModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          eq(advertisingSyncStateModel.kind, input.kind ?? "inventory"),
          eq(advertisingSyncStateModel.status, "queued"),
          eq(advertisingSyncStateModel.queueToken, input.queueToken),
        ),
      )
      .returning({
        id: advertisingSyncStateModel.id,
        generation: advertisingSyncStateModel.currentGeneration,
        cadenceMinutes: advertisingSyncStateModel.cadenceMinutes,
        attempts: advertisingSyncStateModel.attempts,
      })
    return row ?? null
  },

  async heartbeat(
    input: ClaimedRun,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingSyncStateModel)
      .set({ lastHeartbeatAt: input.now })
      .where(ownedRunCondition(input))
      .returning({ id: advertisingSyncStateModel.id })
    return rows.length > 0
  },

  /**
   * Ends a run the worker still owns, and in the SAME transaction applies what
   * the end means: lost access paths, and the async jobs waiting for the pass.
   * Returns false (nothing changed) when the run was taken over: a stale
   * worker never touches its successor's state, paths or jobs.
   */
  async settleRun(
    input: ClaimedRun & {
      outcome: RunOutcome
      /** The account's access paths turned out unusable (the category says why). */
      lostAccessCategory: AdvertisingSyncErrorCategory | null
      jobSettlement: SyncJobSettlement
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const { outcome } = input
    const idleFields = {
      status: "idle" as const,
      claimToken: null,
      lastHeartbeatAt: null,
      updatedAt: input.now,
    }
    const stateUpdate = (() => {
      switch (outcome.kind) {
        case "success":
          return {
            ...idleFields,
            attempts: 0,
            lastSuccessAt: input.now,
            lastErrorCategory: null,
            waitReason: null,
            lastObjectCount: outcome.objectCount,
            nextSyncAt: outcome.nextSyncAt,
            cadenceMinutes: outcome.cadenceMinutes,
          }
        case "partial":
          // Kept data, but no freshness: the listing was cut, so "synced" would be a lie.
          return {
            ...idleFields,
            attempts: 0,
            lastErrorCategory: "tooLarge" as const,
            waitReason: null,
            lastObjectCount: outcome.objectCount,
            nextSyncAt: outcome.nextSyncAt,
            cadenceMinutes: outcome.cadenceMinutes,
          }
        case "failure":
          return {
            ...idleFields,
            lastErrorCategory: outcome.category,
            waitReason: null,
            nextSyncAt: outcome.nextSyncAt,
          }
        case "later":
          return {
            ...idleFields,
            lastErrorCategory: "throttled" as const,
            waitReason: outcome.waitReason,
            nextSyncAt: outcome.nextSyncAt,
          }
        default:
          return outcome satisfies never
      }
    })()
    return await tx.transaction(async (client) => {
      const updatedStates = await client
        .update(advertisingSyncStateModel)
        .set(stateUpdate)
        .where(ownedRunCondition(input))
        .returning({ id: advertisingSyncStateModel.id })
      if (updatedStates.length === 0) {
        return false
      }
      if (input.lostAccessCategory) {
        await client
          .update(advertisingAccountAccessModel)
          .set({
            status: "lost",
            lastErrorCategory: input.lostAccessCategory,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(advertisingAccountAccessModel.workspaceId, input.workspaceId),
              eq(
                advertisingAccountAccessModel.advertisingAccountId,
                input.advertisingAccountId,
              ),
            ),
          )
      }
      // Only the inventory pass serves the async jobs a person or agent asked for.
      const jobSettlement =
        (input.kind ?? "inventory") === "inventory" ? input.jobSettlement : null
      if (jobSettlement?.status === "requeued") {
        await client
          .update(advertisingSyncJobModel)
          // The pass these jobs waited for is over: they wait for the next one (it will adopt them).
          .set({
            status: "queued",
            startedAt: null,
            queueToken: null,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
              eq(
                advertisingSyncJobModel.advertisingAccountId,
                input.advertisingAccountId,
              ),
              eq(advertisingSyncJobModel.status, "running"),
            ),
          )
      } else if (jobSettlement) {
        await client
          .update(advertisingSyncJobModel)
          .set({
            status: jobSettlement.status,
            finishedAt: input.now,
            updatedAt: input.now,
            errorCategory:
              jobSettlement.status === "failed"
                ? jobSettlement.errorCategory
                : null,
            ...(jobSettlement.objectCount === undefined
              ? {}
              : { objectCount: jobSettlement.objectCount }),
          })
          .where(
            and(
              eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
              eq(
                advertisingSyncJobModel.advertisingAccountId,
                input.advertisingAccountId,
              ),
              inArray(advertisingSyncJobModel.status, [...OPEN_JOB_STATUSES]),
            ),
          )
      }
      return true
    })
  },

  /**
   * Marks the account's waiting jobs running (the pass that serves them started),
   * while the claim is still ours: the state row is locked and checked first, so a
   * worker that lost the run never touches its successor's jobs.
   */
  async startJobs(
    input: ClaimedRun,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    return await tx.transaction(async (client) => {
      const [ownedState] = await client
        .select({ id: advertisingSyncStateModel.id })
        .from(advertisingSyncStateModel)
        .where(ownedRunCondition(input))
        .for("update")
      if (!ownedState) {
        return false
      }
      await client
        .update(advertisingSyncJobModel)
        .set({ status: "running", startedAt: input.now, updatedAt: input.now })
        .where(
          and(
            eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncJobModel.advertisingAccountId,
              input.advertisingAccountId,
            ),
            eq(advertisingSyncJobModel.status, "queued"),
          ),
        )
      return true
    })
  },

  /**
   * A manual "sync now", atomically, fenced against a workspace purge: locks the account's sync-state row and
   * either queues a new pass (when idle and past the cooldown), joins the pass
   * already queued, or says why not. A job is created for the pass in the
   * same transaction, so a cancel can find it by its token.
   */
  async requestPass(
    input: CreateSyncJobInput & {
      now: Date
      cooldownMs: number
      queueExpiresAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<RequestPassResult> {
    return await tx.transaction(async (client) => {
      // A workspace being purged takes no new job.
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { kind: "notSyncable" } as const
      }
      const [state] = await client
        .select()
        .from(advertisingSyncStateModel)
        .where(
          and(
            eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncStateModel.advertisingAccountId,
              input.advertisingAccountId,
            ),
            eq(advertisingSyncStateModel.kind, "inventory"),
          ),
        )
        .for("update")
      if (!state || state.cadenceMinutes === null) {
        return { kind: "notSyncable" } as const
      }
      if (state.status === "running") {
        return { kind: "running" } as const
      }
      let queueToken = state.queueToken
      let kind: "queued" | "joined" = "joined"
      if (state.status === "idle") {
        const lastRequestedAtMs = state.lastRequestedAt?.getTime() ?? 0
        if (input.now.getTime() - lastRequestedAtMs < input.cooldownMs) {
          return {
            kind: "cooldown",
            retryAfterSeconds: Math.max(
              1,
              Math.ceil(
                (lastRequestedAtMs + input.cooldownMs - input.now.getTime()) /
                  1000,
              ),
            ),
          } as const
        }
        queueToken = crypto.randomUUID()
        kind = "queued"
        await adoptWaitingJobs(client, state, queueToken)
        await client
          .update(advertisingSyncStateModel)
          .set({
            status: "queued",
            queueToken,
            queueExpiresAt: input.queueExpiresAt,
            lastRequestedAt: input.now,
            updatedAt: input.now,
          })
          .where(eq(advertisingSyncStateModel.id, state.id))
      }
      if (!queueToken) {
        return { kind: "notSyncable" } as const
      }
      const [job] = await client
        .insert(advertisingSyncJobModel)
        .values({
          workspaceId: input.workspaceId,
          advertisingAccountId: input.advertisingAccountId,
          kind: "inventory",
          requestedBy: input.requestedBy,
          queueToken,
        })
        .returning({ id: advertisingSyncJobModel.id })
      return { kind, queueToken, jobId: job?.id as string }
    })
  },

  /**
   * Cancels a job that has not finished. When it was the only job waiting for
   * a queued pass, the pass is taken back (the row waits for its schedule
   * again) and its token is returned so the queue job can be removed; a pass
   * other jobs or the scanner also asked for stays.
   */
  async cancelJob(
    input: { workspaceId: string; id: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<CancelJobResult> {
    return await tx.transaction(async (client) => {
      const [jobAccount] = await client
        .select({
          advertisingAccountId: advertisingSyncJobModel.advertisingAccountId,
        })
        .from(advertisingSyncJobModel)
        .where(
          and(
            eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
            eq(advertisingSyncJobModel.id, input.id),
          ),
        )
      if (!jobAccount) {
        return { kind: "notFound" } as const
      }
      // The state row first, then the job: the order `requestPass` and `settleRun` use,
      // so the three never wait for each other in a circle, and the demand rechecked
      // below cannot change under us.
      await client
        .select({ id: advertisingSyncStateModel.id })
        .from(advertisingSyncStateModel)
        .where(
          and(
            eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncStateModel.advertisingAccountId,
              jobAccount.advertisingAccountId,
            ),
            eq(advertisingSyncStateModel.kind, "inventory"),
          ),
        )
        .for("update")
      const [job] = await client
        .select()
        .from(advertisingSyncJobModel)
        .where(
          and(
            eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
            eq(advertisingSyncJobModel.id, input.id),
          ),
        )
        .for("update")
      if (!job) {
        return { kind: "notFound" } as const
      }
      if (job.status !== "queued" && job.status !== "running") {
        return { kind: "finished" } as const
      }
      await client
        .update(advertisingSyncJobModel)
        .set({
          status: "cancelled",
          finishedAt: input.now,
          updatedAt: input.now,
        })
        .where(eq(advertisingSyncJobModel.id, job.id))
      if (job.status !== "queued" || !job.queueToken) {
        return { kind: "cancelled", removedToken: null } as const
      }
      const [otherQueuedJob] = await client
        .select({ id: advertisingSyncJobModel.id })
        .from(advertisingSyncJobModel)
        .where(
          and(
            eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncJobModel.advertisingAccountId,
              job.advertisingAccountId,
            ),
            eq(advertisingSyncJobModel.queueToken, job.queueToken),
            eq(advertisingSyncJobModel.status, "queued"),
          ),
        )
        .limit(1)
      if (otherQueuedJob) {
        return { kind: "cancelled", removedToken: null } as const
      }
      const releasedStates = await client
        .update(advertisingSyncStateModel)
        .set({
          status: "idle",
          queueToken: null,
          queueExpiresAt: null,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncStateModel.advertisingAccountId,
              job.advertisingAccountId,
            ),
            eq(advertisingSyncStateModel.kind, "inventory"),
            eq(advertisingSyncStateModel.status, "queued"),
            eq(advertisingSyncStateModel.queueToken, job.queueToken),
          ),
        )
        .returning({ id: advertisingSyncStateModel.id })
      return {
        kind: "cancelled",
        removedToken: releasedStates.length > 0 ? job.queueToken : null,
      } as const
    })
  },

  /** The inventory sync states of the workspace, or only of `accountIds` (the health read's bounded list). */
  async listStates(
    input: {
      workspaceId: string
      accountIds?: readonly string[]
      /** The kind of pass: the account's inventory sync unless asked for another (the daily insights pass). */
      kind?: AdvertisingSyncKind
    },
    tx: DatabaseClient = db,
  ) {
    if (input.accountIds?.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(advertisingSyncStateModel)
      .where(
        and(
          eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
          eq(advertisingSyncStateModel.kind, input.kind ?? "inventory"),
          input.accountIds
            ? inArray(advertisingSyncStateModel.advertisingAccountId, [
                ...input.accountIds,
              ])
            : undefined,
        ),
      )
  },

  /**
   * Writes one inventory pass atomically and fenced: the sync-state row is
   * locked and must still be this worker's run (token, running, generation),
   * else nothing is written. Objects the pass saw are stamped with the
   * generation. Only a `complete` pass touches the ones it did not see: first
   * miss marks, a second at least 24 h later tombstones (`unlisted`). An
   * incomplete pass (cut, throttled, lost access) never marks or tombstones.
   * Nothing is written once the workspace purge started (the fence's key
   * share is held until commit, so a purge cannot start meanwhile either).
   */
  async applyInventoryPass(
    input: InventoryPassInput,
    tx: DatabaseClient = db,
  ): Promise<InventoryPassResult> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { applied: false } as const
      }
      const [ownedState] = await client
        .select({ id: advertisingSyncStateModel.id })
        .from(advertisingSyncStateModel)
        .where(ownedRunCondition(input))
        .for("update")
      if (!ownedState) {
        return { applied: false } as const
      }
      const account = {
        workspaceId: input.workspaceId,
        advertisingAccountId: input.advertisingAccountId,
      }
      const campaignIds = await upsertCampaigns(client, input, account)
      const { adSetIdsByKey } = await upsertAdSets(
        client,
        input,
        account,
        campaignIds,
      )
      await upsertAds(client, input, account, campaignIds, adSetIdsByKey)
      const tombstonedCount = input.isComplete
        ? await tombstoneUnseen(client, input)
        : 0
      return { applied: true, tombstonedCount } as const
    })
  },

  /**
   * Writes a poll's targeted re-read. Fenced like a full pass, and against it:
   * the workspace is not purging, the feed row is still ours (claim token,
   * running), and the account's inventory pass is NOT running and still on the
   * generation read before the first remote read, so a full pass that ran in
   * between (newer data) is never overwritten by this older read. Rows are
   * stamped with that generation, so the next complete pass treats them like
   * any other. Counts what could not be placed (a child whose parent is
   * unknown): the caller asks for a reconcile instead of calling it applied.
   */
  async applyTargetedInventory(
    input: TargetedInventoryInput,
    tx: DatabaseClient = db,
  ): Promise<TargetedInventoryResult> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { applied: false, reason: "purging" } as const
      }
      const [ownedFeed] = await client
        .select({ id: advertisingChangeFeedModel.id })
        .from(advertisingChangeFeedModel)
        .where(ownedChangePollCondition(input))
        .for("update")
      if (!ownedFeed) {
        return { applied: false, reason: "notOwner" } as const
      }
      const [inventoryState] = await client
        .select({
          status: advertisingSyncStateModel.status,
          generation: advertisingSyncStateModel.currentGeneration,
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
        .for("update")
      if (
        !inventoryState ||
        inventoryState.status === "running" ||
        inventoryState.generation !== input.expectedGeneration
      ) {
        return { applied: false, reason: "fullPassActive" } as const
      }
      const account = {
        workspaceId: input.workspaceId,
        advertisingAccountId: input.advertisingAccountId,
      }
      const rows = {
        now: input.now,
        generation: inventoryState.generation,
        campaigns: input.campaigns,
        adSets: input.adSets,
        ads: input.ads,
      }
      const campaignIds = await upsertCampaigns(client, rows, account)
      const { adSetIdsByKey, droppedCount: droppedAdSets } = await upsertAdSets(
        client,
        rows,
        account,
        campaignIds,
      )
      const droppedAds = await upsertAds(
        client,
        rows,
        account,
        campaignIds,
        adSetIdsByKey,
      )
      await markRemoved(client, input)
      return { applied: true, unresolvedCount: droppedAdSets + droppedAds }
    })
  },

  // ── Jobs ───────────────────────────────────────────────────────────────

  async findJob(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select()
      .from(advertisingSyncJobModel)
      .where(
        and(
          eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
          eq(advertisingSyncJobModel.id, input.id),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * The workspace's accounts with a job not finished yet, in one query (the
   * health read): a pass the budget postponed leaves its row idle while its
   * jobs still wait. Bounded by the job retention (7 days).
   */
  async listAccountIdsWithOpenJobs(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<Set<string>> {
    const rows = await tx
      .selectDistinct({
        advertisingAccountId: advertisingSyncJobModel.advertisingAccountId,
      })
      .from(advertisingSyncJobModel)
      .where(
        and(
          eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
          inArray(advertisingSyncJobModel.status, [...OPEN_JOB_STATUSES]),
        ),
      )
    return new Set(rows.map((row) => row.advertisingAccountId))
  },

  /** Jobs of an account that are not finished. */
  async listOpenJobIds(
    input: { workspaceId: string; advertisingAccountId: string },
    tx: DatabaseClient = db,
  ) {
    const rows = await tx
      .select({ id: advertisingSyncJobModel.id })
      .from(advertisingSyncJobModel)
      .where(
        and(
          eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
          eq(
            advertisingSyncJobModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          inArray(advertisingSyncJobModel.status, [...OPEN_JOB_STATUSES]),
        ),
      )
    return rows.map((row) => row.id)
  },

  /**
   * A pass that nobody will run (the sync or its network is switched off for
   * the workspace): the state goes back to waiting with no next time (only the
   * next discovery schedules it again), its token is dropped (the resumed work gets
   * a fresh pass and queue job id) and the jobs waiting for THAT pass are
   * cancelled, in one transaction. A pass already replaced by another token
   * (a late job of an older pass) changes nothing: neither the state nor the
   * newer pass's jobs.
   */
  async retirePass(
    input: {
      workspaceId: string
      advertisingAccountId: string
      /** The inventory's unless said. */
      kind?: AdvertisingSyncKind
      queueToken: string
      now: Date
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx.transaction(async (client) => {
      const retiredStates = await client
        .update(advertisingSyncStateModel)
        .set({
          status: "idle",
          queueToken: null,
          queueExpiresAt: null,
          nextSyncAt: null,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncStateModel.advertisingAccountId,
              input.advertisingAccountId,
            ),
            eq(advertisingSyncStateModel.kind, input.kind ?? "inventory"),
            eq(advertisingSyncStateModel.status, "queued"),
            eq(advertisingSyncStateModel.queueToken, input.queueToken),
          ),
        )
        .returning({ id: advertisingSyncStateModel.id })
      if (
        retiredStates.length === 0 ||
        (input.kind ?? "inventory") !== "inventory"
      ) {
        return
      }
      // A queued pass's demand is the queued jobs carrying its token (adopted when it was queued).
      await client
        .update(advertisingSyncJobModel)
        .set({
          status: "cancelled",
          finishedAt: input.now,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(advertisingSyncJobModel.workspaceId, input.workspaceId),
            eq(
              advertisingSyncJobModel.advertisingAccountId,
              input.advertisingAccountId,
            ),
            eq(advertisingSyncJobModel.status, "queued"),
            eq(advertisingSyncJobModel.queueToken, input.queueToken),
          ),
        )
    })
  },

  /**
   * Jobs waiting for a pass that is not queued or running, on an account nobody
   * will run: its network is switched off everywhere (`networks`), or its row is
   * parked with no next time (the network is off for that workspace, or the
   * budget has no room). They are cancelled, at most `limit` per call.
   */
  async cancelStrandedJobs(
    input: {
      networks: readonly AdvertisingNetwork[]
      before: Date
      now: Date
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const isNetworkOff =
      input.networks.length === 0
        ? sql`FALSE`
        : sql`a."network" IN (${sql.join(
            input.networks.map((network) => sql`${network}`),
            sql`, `,
          )})`
    const result = await tx.execute<Record<string, unknown>>(sql`
      UPDATE ${advertisingSyncJobModel} SET "status" = 'cancelled', "finishedAt" = ${input.now}, "updatedAt" = ${input.now}
      WHERE "id" IN (
        SELECT j."id" FROM ${advertisingSyncJobModel} j
        JOIN ${advertisingAccountModel} a ON a."id" = j."advertisingAccountId" AND a."workspaceId" = j."workspaceId"
        WHERE j."status" IN ('queued', 'running')
          AND j."updatedAt" < ${input.before}
          AND (
            ${isNetworkOff}
            OR EXISTS (
              SELECT 1 FROM ${advertisingSyncStateModel} s
              WHERE s."advertisingAccountId" = j."advertisingAccountId" AND s."kind" = 'inventory'
                AND s."status" = 'idle' AND s."nextSyncAt" IS NULL
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${advertisingSyncStateModel} s
            WHERE s."advertisingAccountId" = j."advertisingAccountId" AND s."kind" = 'inventory'
              AND s."status" IN ('queued', 'running')
          )
        ORDER BY j."updatedAt", j."id"
        LIMIT ${input.limit}
        FOR UPDATE OF j SKIP LOCKED
      )
    `)
    return result.rowCount ?? 0
  },

  // ── Retention and cleanup (bounded) ─────────────────────────────────────

  /** Jobs older than the retention (7 days), at most `limit` per call. */
  async deleteOldJobs(
    input: { before: Date; limit: number },
    tx: DatabaseClient = db,
  ) {
    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM ${advertisingSyncJobModel}
      WHERE "id" IN (
        SELECT "id" FROM ${advertisingSyncJobModel}
        WHERE "createdAt" < ${input.before}
        ORDER BY "createdAt", "id"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
    `)
    return result.rowCount ?? 0
  },

  /**
   * Tombstoned objects older than `before`, at most `limit` rows per table per
   * call, and only rows that have NO child left: a parent is never deleted
   * while an ad set or ad still points at it (the delete would cascade through
   * every remaining child past the limit and past the children's retention).
   * Only childless candidates are selected (a parent that keeps children never
   * fills the batch and starves the rows behind it), then LOCKED first (a child insert needs a share lock on its
   * parent, so none can slip in), then rechecked for children in a second
   * statement, then deleted, all in one short transaction.
   */
  async deleteTombstoned(
    input: { before: Date; limit: number },
    tx: DatabaseClient = db,
  ) {
    let deleted = 0
    for (const { table, childless } of buildEntityCleanupSteps()) {
      deleted += await tx.transaction(async (client) => {
        const childlessRows = await client.execute<{ id: string }>(sql`
          SELECT t."id"::text AS "id" FROM ${table} t
          WHERE t."tombstonedAt" IS NOT NULL AND t."tombstonedAt" < ${input.before}
            AND ${childless}
          ORDER BY t."tombstonedAt", t."id"
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        `)
        if (childlessRows.rows.length === 0) {
          return 0
        }
        const result = await client.execute<Record<string, unknown>>(sql`
          DELETE FROM ${table} t
          WHERE t."id" IN (${toSqlIdList(childlessRows.rows.map((row) => row.id))})
            AND ${childless}
        `)
        return result.rowCount ?? 0
      })
    }
    return deleted
  },

  /**
   * Deletes one account in bounded slices, in a short transaction that holds
   * the account row `FOR UPDATE` (a writer's child insert needs a share lock
   * on it, so none can appear between the check and the delete): every
   * dependent table drains a batch, children before parents, and the account
   * row goes only when NO dependent row is left. A locked account or a
   * remaining row is `gone: false` (`deleted` is the progress of this call).
   */
  async deleteAccountSlice(
    input: { workspaceId: string; advertisingAccountId: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<AccountSliceResult> {
    return await tx.transaction(async (client) => {
      const [lockedAccount] = await client
        .select({ id: advertisingAccountModel.id })
        .from(advertisingAccountModel)
        .where(
          and(
            eq(advertisingAccountModel.workspaceId, input.workspaceId),
            eq(advertisingAccountModel.id, input.advertisingAccountId),
          ),
        )
        .for("update", { skipLocked: true })
      if (!lockedAccount) {
        // Gone already, or locked by a writer: only "gone" is done.
        const [existingAccount] = await client
          .select({ id: advertisingAccountModel.id })
          .from(advertisingAccountModel)
          .where(
            and(
              eq(advertisingAccountModel.workspaceId, input.workspaceId),
              eq(advertisingAccountModel.id, input.advertisingAccountId),
            ),
          )
        return { gone: !existingAccount, deleted: 0 }
      }
      let deleted = 0
      for (const { table, childless } of buildEntityCleanupSteps()) {
        const result = await client.execute<Record<string, unknown>>(sql`
          DELETE FROM ${table}
          WHERE "id" IN (
            SELECT t."id" FROM ${table} t
            WHERE t."workspaceId" = ${input.workspaceId}
              AND t."advertisingAccountId" = ${input.advertisingAccountId}
              AND ${childless}
            LIMIT ${input.limit}
            FOR UPDATE SKIP LOCKED
          )
        `)
        deleted += result.rowCount ?? 0
      }
      for (const table of ACCOUNT_LEAF_TABLES) {
        const result = await client.execute<Record<string, unknown>>(sql`
          DELETE FROM ${sql.raw(`"${table}"`)}
          WHERE "id" IN (
            SELECT t."id" FROM ${sql.raw(`"${table}"`)} t
            WHERE t."workspaceId" = ${input.workspaceId}
              AND t."advertisingAccountId" = ${input.advertisingAccountId}
            LIMIT ${input.limit}
            FOR UPDATE SKIP LOCKED
          )
        `)
        deleted += result.rowCount ?? 0
      }
      // The bucket hypertables have no foreign key to cascade: drained here, oldest slice first.
      deleted += await advertisingInsightRepository.deleteAccountSlice(
        {
          workspaceId: input.workspaceId,
          advertisingAccountId: input.advertisingAccountId,
          sliceDays: ACCOUNT_INSIGHT_SLICE_DAYS,
        },
        client,
      )
      if (
        await advertisingInsightRepository.hasAccountRows(
          {
            workspaceId: input.workspaceId,
            advertisingAccountId: input.advertisingAccountId,
          },
          client,
        )
      ) {
        return { gone: false, deleted }
      }
      for (const table of ACCOUNT_DEPENDENT_TABLES) {
        const remainingRows = await client.execute<Record<string, unknown>>(sql`
          SELECT 1 FROM ${sql.raw(`"${table}"`)} t
          WHERE t."workspaceId" = ${input.workspaceId}
            AND t."advertisingAccountId" = ${input.advertisingAccountId}
          LIMIT 1
        `)
        if (remainingRows.rows.length > 0) {
          return { gone: false, deleted }
        }
      }
      await client
        .delete(advertisingAccountModel)
        .where(
          and(
            eq(advertisingAccountModel.workspaceId, input.workspaceId),
            eq(advertisingAccountModel.id, input.advertisingAccountId),
          ),
        )
      return { gone: true, deleted: deleted + 1 }
    })
  },

  // ── Parity with the old ownership table ─────────────────────────────────

  /**
   * Compares `AdsAdOwnership` (the report-read writers, still the reader) with
   * the inventory for one workspace, Meta and TikTok only (Google has no
   * ownership rows), per network: ownership keys the inventory does not know
   * (neither as an ad key nor as an alias), inventory ads the ownership does
   * not have, keys both have with a different account or a different
   * campaign, and the campaign fallback (a fact with no ad key is placed by its
   * campaign): each campaign ownership names with its account, held by the
   * inventory for the same account, missing there, or under another account.
   * Aliases only match; an alias without an ownership row is not a gap.
   * Tombstoned rows count as known (historical mappings are kept). A network
   * with no row of either side answers zeros.
   */
  async getOwnershipParity(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    const result = await tx.execute<{
      network: string
      matched: number
      onlyOwnership: number
      onlyInventory: number
      differentAccount: number
      differentCampaign: number
      campaignMatched: number
      campaignOnlyOwnership: number
      campaignDifferentAccount: number
    }>(sql`
      WITH inventory_keys AS (
        SELECT d."network"::text AS "network", d."adKey" AS "key", a."accountKey", d."campaignKey", false AS "isAlias"
        FROM ${advertisingAdModel} d
        JOIN ${advertisingAccountModel} a ON a."id" = d."advertisingAccountId"
        WHERE d."workspaceId" = ${input.workspaceId} AND d."network" IN ('meta', 'tiktok')
        UNION ALL
        SELECT d."network"::text, alias."key", a."accountKey", d."campaignKey", true
        FROM ${advertisingAdModel} d
        JOIN ${advertisingAccountModel} a ON a."id" = d."advertisingAccountId"
        CROSS JOIN LATERAL unnest(d."aliasKeys") AS alias("key")
        WHERE d."workspaceId" = ${input.workspaceId} AND d."network" IN ('meta', 'tiktok')
      ),
      ownership_keys AS (
        SELECT o."network"::text AS "network", o."adKey" AS "key", o."adAccountId", o."campaignId"
        FROM ${adsAdOwnershipModel} o
        WHERE o."workspaceId" = ${input.workspaceId}
      ),
      joined AS (
        SELECT COALESCE(ownership_keys."network", inventory_keys."network") AS "network",
               ownership_keys."key" AS "ownershipKey", inventory_keys."key" AS "inventoryKey",
               ownership_keys."adAccountId", inventory_keys."accountKey",
               ownership_keys."campaignId", inventory_keys."campaignKey",
               COALESCE(inventory_keys."isAlias", false) AS "isAlias"
        FROM ownership_keys FULL JOIN inventory_keys ON inventory_keys."network" = ownership_keys."network" AND inventory_keys."key" = ownership_keys."key"
      ),
      ad_parity AS (
        SELECT j."network",
          count(*) FILTER (WHERE j."ownershipKey" IS NOT NULL AND j."inventoryKey" IS NOT NULL AND j."adAccountId" = j."accountKey")::int AS "matched",
          count(*) FILTER (WHERE j."ownershipKey" IS NOT NULL AND j."inventoryKey" IS NULL)::int AS "onlyOwnership",
          count(*) FILTER (WHERE j."ownershipKey" IS NULL AND j."inventoryKey" IS NOT NULL AND NOT j."isAlias")::int AS "onlyInventory",
          count(*) FILTER (WHERE j."ownershipKey" IS NOT NULL AND j."inventoryKey" IS NOT NULL AND j."adAccountId" <> j."accountKey")::int AS "differentAccount",
          count(*) FILTER (WHERE j."campaignId" IS NOT NULL AND j."inventoryKey" IS NOT NULL AND j."campaignId" IS DISTINCT FROM j."campaignKey")::int AS "differentCampaign"
        FROM joined j
        GROUP BY j."network"
      ),
      ownership_campaigns AS (
        SELECT DISTINCT o."network"::text AS "network", o."campaignId", o."adAccountId"
        FROM ${adsAdOwnershipModel} o
        WHERE o."workspaceId" = ${input.workspaceId} AND o."campaignId" IS NOT NULL
      ),
      campaign_parity AS (
        SELECT oc."network",
          count(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM ${advertisingCampaignModel} c
            JOIN ${advertisingAccountModel} a ON a."id" = c."advertisingAccountId"
            WHERE c."workspaceId" = ${input.workspaceId} AND a."network"::text = oc."network"
              AND c."campaignKey" = oc."campaignId" AND a."accountKey" = oc."adAccountId"
          ))::int AS "campaignMatched",
          count(*) FILTER (WHERE NOT EXISTS (
            SELECT 1 FROM ${advertisingCampaignModel} c
            JOIN ${advertisingAccountModel} a ON a."id" = c."advertisingAccountId"
            WHERE c."workspaceId" = ${input.workspaceId} AND a."network"::text = oc."network"
              AND c."campaignKey" = oc."campaignId"
          ))::int AS "campaignOnlyOwnership",
          count(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM ${advertisingCampaignModel} c
            JOIN ${advertisingAccountModel} a ON a."id" = c."advertisingAccountId"
            WHERE c."workspaceId" = ${input.workspaceId} AND a."network"::text = oc."network"
              AND c."campaignKey" = oc."campaignId" AND a."accountKey" <> oc."adAccountId"
          ))::int AS "campaignDifferentAccount"
        FROM ownership_campaigns oc
        GROUP BY oc."network"
      )
      SELECT n."network",
        COALESCE(ad_parity."matched", 0) AS "matched",
        COALESCE(ad_parity."onlyOwnership", 0) AS "onlyOwnership",
        COALESCE(ad_parity."onlyInventory", 0) AS "onlyInventory",
        COALESCE(ad_parity."differentAccount", 0) AS "differentAccount",
        COALESCE(ad_parity."differentCampaign", 0) AS "differentCampaign",
        COALESCE(campaign_parity."campaignMatched", 0) AS "campaignMatched",
        COALESCE(campaign_parity."campaignOnlyOwnership", 0) AS "campaignOnlyOwnership",
        COALESCE(campaign_parity."campaignDifferentAccount", 0) AS "campaignDifferentAccount"
      FROM (VALUES ('meta'), ('tiktok')) AS n("network")
      LEFT JOIN ad_parity ON ad_parity."network" = n."network"
      LEFT JOIN campaign_parity ON campaign_parity."network" = n."network"
      ORDER BY n."network"
    `)
    return result.rows
  },

  /** Workspaces whose inventory was synced most recently (a bounded sample for the parity report). */
  async listRecentlySyncedWorkspaceIds(
    input: { limit: number },
    tx: DatabaseClient = db,
  ) {
    const rows = await tx
      .select({ workspaceId: advertisingSyncStateModel.workspaceId })
      .from(advertisingSyncStateModel)
      .where(
        and(
          eq(advertisingSyncStateModel.kind, "inventory"),
          sql`${advertisingSyncStateModel.lastSuccessAt} IS NOT NULL`,
        ),
      )
      .orderBy(desc(advertisingSyncStateModel.lastSuccessAt))
      .limit(input.limit)
    return [...new Set(rows.map((row) => row.workspaceId))]
  },

  /** Fleet counters for the metrics log and the runbook: one pass over the sync-state rows (run hourly, not per request). */
  async getFleetMetrics(
    input: { now: Date; staleBefore: Date },
    tx: DatabaseClient = db,
  ) {
    const result = await tx.execute<{
      idle: number
      queued: number
      running: number
      parked: number
      dueNow: number
      oldestDueSeconds: number | null
      failing: number
      neverSynced: number
      stale: number
    }>(sql`
      SELECT
        count(*) FILTER (WHERE "status" = 'idle')::int AS "idle",
        count(*) FILTER (WHERE "status" = 'queued')::int AS "queued",
        count(*) FILTER (WHERE "status" = 'running')::int AS "running",
        count(*) FILTER (WHERE "cadenceMinutes" IS NULL)::int AS "parked",
        count(*) FILTER (WHERE "status" = 'idle' AND "nextSyncAt" <= ${input.now})::int AS "dueNow",
        EXTRACT(EPOCH FROM (${input.now} - min("nextSyncAt") FILTER (WHERE "status" = 'idle' AND "nextSyncAt" <= ${input.now})))::int AS "oldestDueSeconds",
        count(*) FILTER (WHERE "lastErrorCategory" IS NOT NULL AND "lastErrorCategory" <> 'throttled')::int AS "failing",
        count(*) FILTER (WHERE "cadenceMinutes" IS NOT NULL AND "lastSuccessAt" IS NULL)::int AS "neverSynced",
        count(*) FILTER (WHERE "cadenceMinutes" IS NOT NULL AND "lastSuccessAt" < ${input.staleBefore})::int AS "stale"
      FROM ${advertisingSyncStateModel}
      WHERE "kind" = 'inventory'
    `)
    return result.rows[0]
  },
}

type TransactionClient = Parameters<
  Parameters<DatabaseClient["transaction"]>[0]
>[0]
type AccountScope = { workspaceId: string; advertisingAccountId: string }

async function upsertCampaigns(
  client: TransactionClient,
  input: UpsertRows,
  account: AccountScope,
): Promise<Map<string, string>> {
  const campaignIdsByKey = new Map<string, string>()
  for (const batch of splitIntoBatches(
    input.campaigns,
    INVENTORY_UPSERT_BATCH_SIZE,
  )) {
    const rows = await client
      .insert(advertisingCampaignModel)
      .values(
        batch.map(({ key, objective, ...fields }) => ({
          ...account,
          ...fields,
          campaignKey: key,
          objective,
          lastSeenAt: input.now,
          lastSeenGeneration: input.generation,
        })),
      )
      .onConflictDoUpdate({
        target: [
          advertisingCampaignModel.advertisingAccountId,
          advertisingCampaignModel.campaignKey,
        ],
        set: {
          ...entityConflictUpdate(input.now, input.generation),
          ...budgetConflictUpdate(),
          objective: sql`excluded."objective"`,
        },
      })
      .returning({
        id: advertisingCampaignModel.id,
        key: advertisingCampaignModel.campaignKey,
      })
    for (const row of rows) {
      campaignIdsByKey.set(row.key, row.id)
    }
  }
  return campaignIdsByKey
}

/** Campaign ids by key for keys a child names that the pass did not list (read from the table). */
async function loadMissingCampaignIds(
  client: TransactionClient,
  account: AccountScope,
  campaignIdsByKey: Map<string, string>,
  keys: readonly string[],
): Promise<Map<string, string>> {
  const missingKeys = [...new Set(keys)].filter(
    (key) => !campaignIdsByKey.has(key),
  )
  for (const keyBatch of splitIntoBatches(missingKeys, 1000)) {
    const rows = await client
      .select({
        id: advertisingCampaignModel.id,
        key: advertisingCampaignModel.campaignKey,
      })
      .from(advertisingCampaignModel)
      .where(
        and(
          eq(
            advertisingCampaignModel.advertisingAccountId,
            account.advertisingAccountId,
          ),
          inArray(advertisingCampaignModel.campaignKey, keyBatch),
        ),
      )
    for (const row of rows) {
      campaignIdsByKey.set(row.key, row.id)
    }
  }
  return campaignIdsByKey
}

async function upsertAdSets(
  client: TransactionClient,
  input: UpsertRows,
  account: AccountScope,
  campaignIds: Map<string, string>,
): Promise<{ adSetIdsByKey: Map<string, string>; droppedCount: number }> {
  await loadMissingCampaignIds(
    client,
    account,
    campaignIds,
    input.adSets.map((adSet) => adSet.campaignKey),
  )
  const adSetIdsByKey = new Map<string, string>()
  // An ad set whose campaign is unknown cannot be stored (the foreign key); it is not seen this pass.
  const adSetsWithCampaign = input.adSets.filter((adSet) =>
    campaignIds.has(adSet.campaignKey),
  )
  for (const batch of splitIntoBatches(
    adSetsWithCampaign,
    INVENTORY_UPSERT_BATCH_SIZE,
  )) {
    const rows = await client
      .insert(advertisingAdSetModel)
      .values(
        batch.map(({ key, campaignKey, ...fields }) => ({
          ...account,
          ...fields,
          adSetKey: key,
          campaignKey,
          advertisingCampaignId: campaignIds.get(campaignKey) as string,
          lastSeenAt: input.now,
          lastSeenGeneration: input.generation,
        })),
      )
      .onConflictDoUpdate({
        target: [
          advertisingAdSetModel.advertisingAccountId,
          advertisingAdSetModel.adSetKey,
        ],
        set: {
          ...entityConflictUpdate(input.now, input.generation),
          ...budgetConflictUpdate(),
          campaignKey: sql`excluded."campaignKey"`,
          advertisingCampaignId: sql`excluded."advertisingCampaignId"`,
        },
      })
      .returning({
        id: advertisingAdSetModel.id,
        key: advertisingAdSetModel.adSetKey,
      })
    for (const row of rows) {
      adSetIdsByKey.set(row.key, row.id)
    }
  }
  return {
    adSetIdsByKey,
    droppedCount: input.adSets.length - adSetsWithCampaign.length,
  }
}

async function upsertAds(
  client: TransactionClient,
  input: UpsertRows,
  account: AccountScope,
  campaignIds: Map<string, string>,
  adSetIds: Map<string, string>,
): Promise<number> {
  await loadMissingCampaignIds(
    client,
    account,
    campaignIds,
    input.ads.map((ad) => ad.campaignKey),
  )
  const missingAdSetKeys = [
    ...new Set(input.ads.map((ad) => ad.adSetKey)),
  ].filter((key) => !adSetIds.has(key))
  for (const keyBatch of splitIntoBatches(missingAdSetKeys, 1000)) {
    const rows = await client
      .select({
        id: advertisingAdSetModel.id,
        key: advertisingAdSetModel.adSetKey,
      })
      .from(advertisingAdSetModel)
      .where(
        and(
          eq(
            advertisingAdSetModel.advertisingAccountId,
            account.advertisingAccountId,
          ),
          inArray(advertisingAdSetModel.adSetKey, keyBatch),
        ),
      )
    for (const row of rows) {
      adSetIds.set(row.key, row.id)
    }
  }
  const network = await getAccountNetwork(client, account)
  const adsWithParents = input.ads.filter(
    (ad) => campaignIds.has(ad.campaignKey) && adSetIds.has(ad.adSetKey),
  )
  for (const batch of splitIntoBatches(
    adsWithParents,
    INVENTORY_UPSERT_BATCH_SIZE,
  )) {
    await client
      .insert(advertisingAdModel)
      .values(
        batch.map(({ key, ...fields }) => ({
          ...account,
          ...fields,
          network,
          adKey: key,
          advertisingCampaignId: campaignIds.get(fields.campaignKey) as string,
          advertisingAdSetId: adSetIds.get(fields.adSetKey) as string,
          lastSeenAt: input.now,
          lastSeenGeneration: input.generation,
        })),
      )
      .onConflictDoUpdate({
        target: [
          advertisingAdModel.workspaceId,
          advertisingAdModel.network,
          advertisingAdModel.adKey,
        ],
        set: {
          ...entityConflictUpdate(input.now, input.generation),
          advertisingAccountId: sql`excluded."advertisingAccountId"`,
          advertisingCampaignId: sql`excluded."advertisingCampaignId"`,
          advertisingAdSetId: sql`excluded."advertisingAdSetId"`,
          campaignKey: sql`excluded."campaignKey"`,
          adSetKey: sql`excluded."adSetKey"`,
          creativeKey: sql`excluded."creativeKey"`,
          aliasKeys: sql`excluded."aliasKeys"`,
        },
      })
  }
  return input.ads.length - adsWithParents.length
}

async function getAccountNetwork(
  client: TransactionClient,
  account: AccountScope,
) {
  const [row] = await client
    .select({ network: advertisingAccountModel.network })
    .from(advertisingAccountModel)
    .where(
      and(
        eq(advertisingAccountModel.workspaceId, account.workspaceId),
        eq(advertisingAccountModel.id, account.advertisingAccountId),
      ),
    )
  if (!row) {
    throw new Error("Advertising account is gone")
  }
  return row.network
}

/** First complete miss marks `firstMissedAt`; a second, 24 h later, tombstones. Children first so a tombstoned parent never keeps a live child. */
async function tombstoneUnseen(
  client: TransactionClient,
  input: InventoryPassInput,
): Promise<number> {
  const missedBefore = new Date(input.now.getTime() - TOMBSTONE_MIN_GAP_MS)
  let tombstoned = 0
  for (const table of [
    advertisingAdModel,
    advertisingAdSetModel,
    advertisingCampaignModel,
  ]) {
    const unseenCondition = sql`"advertisingAccountId" = ${input.advertisingAccountId} AND "lastSeenGeneration" < ${input.generation} AND "tombstonedAt" IS NULL`
    await client.execute(
      sql`UPDATE ${table} SET "firstMissedAt" = ${input.now}, "updatedAt" = ${input.now} WHERE ${unseenCondition} AND "firstMissedAt" IS NULL`,
    )
    const result = await client.execute<Record<string, unknown>>(sql`
      UPDATE ${table}
      SET "tombstonedAt" = ${input.now}, "status" = 'unlisted', "updatedAt" = ${input.now}
      WHERE ${unseenCondition} AND "firstMissedAt" <= ${missedBefore}
    `)
    tombstoned += result.rowCount ?? 0
  }
  return tombstoned
}

/** Google said the resource is REMOVED: the row is deleted (its own state only; children are re-read, never cascaded). */
async function markRemoved(
  client: TransactionClient,
  input: TargetedInventoryInput,
): Promise<void> {
  const removals = [
    {
      table: advertisingCampaignModel,
      keyColumn: advertisingCampaignModel.campaignKey,
      keys: input.removed.campaignKeys,
    },
    {
      table: advertisingAdSetModel,
      keyColumn: advertisingAdSetModel.adSetKey,
      keys: input.removed.adSetKeys,
    },
    {
      table: advertisingAdModel,
      keyColumn: advertisingAdModel.adKey,
      keys: input.removed.adKeys,
    },
  ] as const
  for (const { table, keyColumn, keys } of removals) {
    for (const keyBatch of splitIntoBatches(keys, 1000)) {
      await client
        .update(table)
        .set({
          status: "deleted",
          providerStatus: "REMOVED",
          tombstonedAt: input.now,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(table.advertisingAccountId, input.advertisingAccountId),
            inArray(keyColumn, keyBatch),
            isNull(table.tombstonedAt),
          ),
        )
    }
  }
}

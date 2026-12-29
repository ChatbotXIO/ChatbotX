import { advertisingNetworks } from "@chatbotx.io/database/partials"
import {
  adsAttentionRepository,
  advertisingChangeFeedRepository,
  advertisingDiscoveryRepository,
  advertisingInsightRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsSyncInventoryJobId,
  adsSyncQueue,
  buildAdsSyncChangesJob,
  buildAdsSyncDiscoverJob,
  buildAdsSyncInsightsJob,
  buildAdsSyncInventoryJob,
} from "@chatbotx.io/worker-config"
import { isAdsAttentionEnabled } from "../ads-attention/keys"
import { logger } from "../logger"
import { runChangePoll } from "./change-feed/change-poll"
import { reconcileSyncCredentials } from "./credential-reassignment"
import { discoverWorkspace } from "./discovery"
import {
  isNetworkSyncEnabledForWorkspace,
  listNetworksConfiguredAnywhere,
} from "./enabled-networks"
import { adsSyncException } from "./errors"
import { getSyncHealthState, STALLED_AFTER_MS } from "./health"
import { forgetHealthSnapshots, loadHealthSnapshot } from "./health-snapshot"
import { runInsights } from "./insights/run"
import { subtractUtcMonths } from "./insights/time"
import { runInventory } from "./inventory-run"
import { isAdsChangeFeedEnabled, isAdsSyncEnabled } from "./keys"
import { refreshConsumerCounts } from "./planning"
import {
  MANUAL_REDISCOVERY_COOLDOWN_MS,
  requestRediscovery,
} from "./rediscovery"
import {
  DEFAULT_HEALTH_ACCOUNTS_PAGE_SIZE,
  type SyncHealth,
  type SyncHealthAccountsPage,
  type SyncJob,
} from "./schema"

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
/** Accounts per network `ads.getSyncHealth` returns unless asked for another number (a card shows 5, then all of these). */
export const DEFAULT_HEALTH_ACCOUNTS_PER_NETWORK = 100
/** A person pressing "Sync now" waits this long between two presses on one account. */
export const MANUAL_SYNC_COOLDOWN_MS = 5 * MINUTE_MS
/** A queued pass whose job never claimed it is queued again (same token, its job added or retried) after this. */
const QUEUED_PASS_EXPIRY_MS = 10 * MINUTE_MS
const SCAN_BATCH_SIZE = 200
const DISCOVERY_BATCH_SIZE = 100
/** Retention: jobs a week, tombstoned objects 90 days. */
export const JOB_RETENTION_MS = 7 * DAY_MS
export const TOMBSTONE_RETENTION_MS = 90 * DAY_MS
/** One cleanup batch, and how long a maintenance run keeps draining batches before it leaves the rest to the next hour. */
const CLEANUP_BATCH_SIZE = 500
const MAINTENANCE_BUDGET_MS = 20 * MINUTE_MS
const SEED_BATCH_SIZE = 200
const PARITY_SAMPLE_SIZE = 20
const STALE_AFTER_MS = 2 * DAY_MS
/** Jobs waiting for a pass nobody runs (their network is switched off) are cancelled after this long. */
const STRANDED_JOB_AFTER_MS = HOUR_MS
const ALL_NETWORKS = advertisingNetworks.options
/** The oldest instant each grain of stored insights is kept to (the policies of the migration: 25 calendar months, 90 days). */
const INSIGHT_RETENTION_FLOORS = [
  {
    grain: "daily",
    floorAt: (now: Date) => subtractUtcMonths(now, 25),
  },
  {
    grain: "hourly",
    floorAt: (now: Date) => new Date(now.getTime() - 90 * DAY_MS),
  },
] as const

const toIsoOrNull = (date: Date | null): string | null =>
  date?.toISOString() ?? null

type SyncJobRow = NonNullable<
  Awaited<ReturnType<typeof advertisingSyncRepository.findJob>>
>

function toSyncJob(
  job: SyncJobRow,
  account: { network: SyncJob["network"]; accountKey: string },
): SyncJob {
  return {
    id: job.id,
    status: job.status,
    network: account.network,
    adAccountId: account.accountKey,
    createdAt: job.createdAt.toISOString(),
    startedAt: toIsoOrNull(job.startedAt),
    finishedAt: toIsoOrNull(job.finishedAt),
    errorCategory: job.errorCategory ?? null,
    objectCount: job.objectCount,
  }
}

type QueueJob = NonNullable<Awaited<ReturnType<typeof adsSyncQueue.getJob>>>
/** What BullMQ holds under a pass's job id: a job state, `unknown` (removed meanwhile) or nothing. */
type QueueJobState = Awaited<ReturnType<QueueJob["getState"]>> | "missing"

/** What makes a pass's queue job run, by what BullMQ holds under its id. */
const RECOVERY_BY_QUEUE_JOB_STATE: Readonly<
  Record<QueueJobState, "none" | "retry" | "add">
> = {
  waiting: "none",
  active: "none",
  delayed: "none",
  prioritized: "none",
  "waiting-children": "none",
  // Kept after its end (a job that failed every attempt before it could claim, e.g. while the
  // database was down, is kept a week): an add under its id would be ignored forever.
  completed: "retry",
  failed: "retry",
  unknown: "add",
  missing: "add",
}

/** Rounds of read-then-act: each lost race (another recovery, a removal) is read again. */
const MAX_ENQUEUE_ATTEMPTS = 3

/**
 * Makes sure a queued pass has a queue job that will run. The id is made of the
 * pass's token, so a live job is left alone, a finished one is retried with its
 * attempts reset and a missing one is added. A scanner and a "Sync now" may
 * recover the same job at once: when the action fails because the job changed
 * after it was read, it is read again (bounded); a Redis error on the read
 * propagates, and so does an action that keeps failing on an unchanged job.
 */
async function enqueueQueuedJob(
  job:
    | ReturnType<typeof buildAdsSyncInventoryJob>
    | ReturnType<typeof buildAdsSyncInsightsJob>
    | ReturnType<typeof buildAdsSyncChangesJob>,
): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < MAX_ENQUEUE_ATTEMPTS; attempt += 1) {
    const queuedJob = await adsSyncQueue.getJob(job.opts.jobId)
    const queueJobState: QueueJobState = queuedJob
      ? await queuedJob.getState()
      : "missing"
    const recovery = RECOVERY_BY_QUEUE_JOB_STATE[queueJobState]
    if (recovery === "none") {
      return
    }
    try {
      if (recovery === "retry" && queuedJob) {
        await queuedJob.retry(
          queueJobState === "completed" ? "completed" : "failed",
          {
            resetAttemptsMade: true,
            resetAttemptsStarted: true,
          },
        )
        return
      }
      await adsSyncQueue.add(job.name, job.data, job.opts)
      return
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

/**
 * The queue job of a pass whose demand is already committed: a failure is
 * logged, never thrown, since the database still holds the queued pass and the
 * scanner queues it again when it expires (one account never stops a batch,
 * and a "Sync now" never fails after its job was created).
 */
async function tryEnqueueSyncJob(input: {
  workspaceId: string
  advertisingAccountId: string
  kind: string
  queueToken: string
}): Promise<void> {
  try {
    const { kind, ...pass } = input
    await enqueueQueuedJob(
      kind === "inventory"
        ? buildAdsSyncInventoryJob(pass)
        : buildAdsSyncInsightsJob({ ...pass, kind }),
    )
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: input.workspaceId,
        advertisingAccountId: input.advertisingAccountId,
      },
      "Ads sync queue job could not be added; the scanner queues the pass again when it expires",
    )
  }
}

/** Removes a queued pass's queue job (best effort: the pass is also fenced by its token). */
async function removeQueuedJob(
  advertisingAccountId: string,
  queueToken: string,
): Promise<void> {
  try {
    await adsSyncQueue.remove(
      adsSyncInventoryJobId(advertisingAccountId, queueToken),
    )
  } catch (err) {
    logger.warn({ err }, "Ads sync queue job could not be removed")
  }
}

/** One maintenance step's result: how much it removed, and whether work is known to remain even if this call removed none. */
type MaintenanceStepResult = { progress: number; hasRemainingWork?: boolean }

/**
 * Runs `step` until it makes no progress or the time budget is used up. True
 * when work is left: the budget ran out, or the last call still reported work
 * (an account whose rows are locked makes no progress yet is not done).
 */
async function runStepUntilDrained(
  step: () => Promise<MaintenanceStepResult>,
  deadlineMs: number,
): Promise<boolean> {
  while (Date.now() < deadlineMs) {
    const stepResult = await step()
    if (stepResult.progress === 0) {
      return stepResult.hasRemainingWork === true
    }
  }
  return true
}

const toCountedStep =
  (step: () => Promise<number>) =>
  async (): Promise<MaintenanceStepResult> => ({
    progress: await step(),
  })

export const adsSyncService = {
  /**
   * The minute scanner: queues the due discoveries (one token per workspace) and
   * the due inventory passes (one token per pass), only for the networks the
   * sync is switched on for. Nothing here reads the connection tables.
   */
  async scan(now: Date = new Date()): Promise<{
    discoveries: number
    inventories: number
    insights: number
    changePolls: number
  }> {
    const configuredNetworks = await listNetworksConfiguredAnywhere()
    if (configuredNetworks.length === 0) {
      return { discoveries: 0, inventories: 0, insights: 0, changePolls: 0 }
    }
    const queuedDiscoveries = await advertisingDiscoveryRepository.queueDue({
      limit: DISCOVERY_BATCH_SIZE,
      now,
    })
    for (const { workspaceId, token } of queuedDiscoveries) {
      const job = buildAdsSyncDiscoverJob({ workspaceId, token })
      await adsSyncQueue.add(job.name, job.data, job.opts)
    }
    const queuedPasses = await advertisingSyncRepository.queueDue({
      batchSize: SCAN_BATCH_SIZE,
      now,
      queuedUntil: new Date(now.getTime() + QUEUED_PASS_EXPIRY_MS),
      stalledBefore: new Date(now.getTime() - STALLED_AFTER_MS),
    })
    for (const queuedPass of queuedPasses) {
      await tryEnqueueSyncJob(queuedPass)
    }
    const queuedPolls =
      isAdsChangeFeedEnabled() && configuredNetworks.includes("google")
        ? await advertisingChangeFeedRepository.queueDue({
            batchSize: SCAN_BATCH_SIZE,
            now,
            queuedUntil: new Date(now.getTime() + QUEUED_PASS_EXPIRY_MS),
            stalledBefore: new Date(now.getTime() - STALLED_AFTER_MS),
            recheckAt: new Date(now.getTime() + HOUR_MS),
          })
        : []
    for (const queuedPoll of queuedPolls) {
      try {
        await enqueueQueuedJob(buildAdsSyncChangesJob(queuedPoll))
      } catch (err) {
        // The row stays queued; the next scan after its expiry adds the job again.
        logger.warn(
          { err, advertisingAccountId: queuedPoll.advertisingAccountId },
          "Ads change poll queue job could not be added",
        )
      }
    }
    // The one fleet-wide count per network per minute the planners read.
    await refreshConsumerCounts(configuredNetworks)
    return {
      discoveries: queuedDiscoveries.length,
      inventories: queuedPasses.filter((pass) => pass.kind === "inventory")
        .length,
      insights: queuedPasses.filter((pass) => pass.kind !== "inventory").length,
      changePolls: queuedPolls.length,
    }
  },

  discover: discoverWorkspace,
  runInventory,
  runInsights,
  runChangePoll,

  /**
   * Hourly: seeds the discovery rows of new connections and prunes those of
   * removed ones, moves accounts still on a credential their workspace no
   * longer resolves (and replans the workspaces that need it), then drains the retention (old jobs, long-tombstoned
   * objects, deleted accounts) in bounded batches for as long as the time
   * budget lasts, then logs the fleet metrics and the ownership parity of a
   * sample. Work left over waits for the next hour.
   */
  async maintain(now: Date = new Date()): Promise<{ backlog: boolean }> {
    const deadlineMs = Date.now() + MAINTENANCE_BUDGET_MS
    const configuredNetworks = await listNetworksConfiguredAnywhere()
    const disabledNetworks = ALL_NETWORKS.filter(
      (network) => !configuredNetworks.includes(network),
    )
    const stepBacklogs = await Promise.all([
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingDiscoveryRepository.seedMissing({
            limit: SEED_BATCH_SIZE,
            now,
          }),
        ),
        deadlineMs,
      ),
      // Google accounts whose first clean inventory pass is done start polling for changes.
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingChangeFeedRepository.seedMissing({
            limit: SEED_BATCH_SIZE,
            now,
          }),
        ),
        deadlineMs,
      ),
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingDiscoveryRepository.pruneOrphans({
            limit: SEED_BATCH_SIZE,
          }),
        ),
        deadlineMs,
      ),
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingSyncRepository.deleteOldJobs({
            before: new Date(now.getTime() - JOB_RETENTION_MS),
            limit: CLEANUP_BATCH_SIZE,
          }),
        ),
        deadlineMs,
      ),
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingSyncRepository.deleteTombstoned({
            before: new Date(now.getTime() - TOMBSTONE_RETENTION_MS),
            limit: CLEANUP_BATCH_SIZE,
          }),
        ),
        deadlineMs,
      ),
      runStepUntilDrained(() => purgeDeletedAccounts(now), deadlineMs),
      // The stored insights' claim follows the retention policies (they drop whole chunks on their own).
      ...INSIGHT_RETENTION_FLOORS.map(({ grain, floorAt }) =>
        runStepUntilDrained(
          toCountedStep(() =>
            advertisingInsightRepository.clipCoverage({
              grain,
              floor: floorAt(now),
              limit: CLEANUP_BATCH_SIZE,
            }),
          ),
          deadlineMs,
        ),
      ),
      // Accounts whose stored credential is not the one their workspace resolves now (a credential
      // change's batch skipped a locked row or stopped at its cap, or a listing wrote an older credential).
      ...ALL_NETWORKS.map((network) =>
        runStepUntilDrained(
          toCountedStep(() =>
            reconcileSyncCredentials({
              network,
              credentialOwnerId: null,
              maxBatches: 1,
            }),
          ),
          deadlineMs,
        ),
      ),
      // Jobs that wait for a pass nobody will run (the sync or a network was switched off).
      runStepUntilDrained(
        toCountedStep(() =>
          advertisingSyncRepository.cancelStrandedJobs({
            networks: disabledNetworks,
            before: new Date(now.getTime() - STRANDED_JOB_AFTER_MS),
            now,
            limit: CLEANUP_BATCH_SIZE,
          }),
        ),
        deadlineMs,
      ),
    ])
    const hasBacklog = stepBacklogs.some(Boolean)
    await logFleetMetrics(now, hasBacklog)
    return { backlog: hasBacklog }
  },

  /** `AdsAdOwnership` against the inventory for one workspace (the parity check; readers are not switched). */
  getOwnershipParity: (workspaceId: string) =>
    advertisingSyncRepository.getOwnershipParity({ workspaceId }),

  /**
   * `ads.syncAdAccount`: asks for a pass now, atomically. Joins a pass already
   * queued (one pass serves every job waiting for it), refuses a running one
   * with a real retry time and a repeat inside the cooldown. The
   * `Idempotency-Key` of the request is honoured by the public route's own
   * middleware.
   */
  async requestSync(input: {
    workspaceId: string
    network: SyncJob["network"]
    adAccountId: string
    requestedBy: string | null
    now?: Date
  }): Promise<SyncJob> {
    if (
      !(await isNetworkSyncEnabledForWorkspace(
        input.workspaceId,
        input.network,
      ))
    ) {
      throw adsSyncException("syncDisabled")
    }
    const now = input.now ?? new Date()
    const accounts = await advertisingInventoryRepository.listAccounts({
      workspaceId: input.workspaceId,
    })
    const account = accounts.find(
      (entry) =>
        entry.network === input.network &&
        entry.accountKey === input.adAccountId,
    )
    if (!account) {
      throw adsSyncException("adAccountNotSynced")
    }
    if (account.lifecycle !== "active") {
      throw adsSyncException("adAccountNotSyncable")
    }
    const requestResult = await advertisingSyncRepository.requestPass({
      workspaceId: input.workspaceId,
      advertisingAccountId: account.id,
      requestedBy: input.requestedBy,
      now,
      cooldownMs: MANUAL_SYNC_COOLDOWN_MS,
      queueExpiresAt: new Date(now.getTime() + QUEUED_PASS_EXPIRY_MS),
    })
    forgetHealthSnapshots(input.workspaceId)
    switch (requestResult.kind) {
      case "notSyncable":
        throw adsSyncException("adAccountNotSyncable")
      case "running":
        throw adsSyncException("syncInProgress", { retryAfterSeconds: 60 })
      case "cooldown":
        throw adsSyncException("syncCooldown", {
          retryAfterSeconds: requestResult.retryAfterSeconds,
        })
      case "queued":
      case "joined": {
        // The same job id for the same pass: a scan and this request never make two.
        await tryEnqueueSyncJob({
          workspaceId: input.workspaceId,
          advertisingAccountId: account.id,
          kind: "inventory",
          queueToken: requestResult.queueToken,
        })
        const job = await advertisingSyncRepository.findJob({
          workspaceId: input.workspaceId,
          id: requestResult.jobId,
        })
        if (!job) {
          throw adsSyncException("syncJobNotFound")
        }
        return toSyncJob(job, account)
      }
      default:
        return requestResult satisfies never
    }
  },

  async getJob(input: {
    workspaceId: string
    jobId: string
  }): Promise<SyncJob> {
    const job = await advertisingSyncRepository.findJob({
      workspaceId: input.workspaceId,
      id: input.jobId,
    })
    if (!job) {
      throw adsSyncException("syncJobNotFound")
    }
    return toSyncJob(
      job,
      await getJobAccount(input.workspaceId, job.advertisingAccountId),
    )
  },

  /**
   * Cancels a job that has not finished. A pass only this job asked for is taken
   * back (the account waits for its schedule again) and its queue job removed; a
   * pass other jobs or the scanner also want still runs. A pass already reading
   * finishes its own write.
   */
  async cancelJob(input: {
    workspaceId: string
    jobId: string
  }): Promise<SyncJob> {
    const cancelResult = await advertisingSyncRepository.cancelJob({
      workspaceId: input.workspaceId,
      id: input.jobId,
      now: new Date(),
    })
    forgetHealthSnapshots(input.workspaceId)
    if (cancelResult.kind === "notFound") {
      throw adsSyncException("syncJobNotFound")
    }
    if (cancelResult.kind === "finished") {
      throw adsSyncException("syncJobFinished")
    }
    const job = await advertisingSyncRepository.findJob({
      workspaceId: input.workspaceId,
      id: input.jobId,
    })
    if (!job) {
      throw adsSyncException("syncJobNotFound")
    }
    if (cancelResult.removedToken) {
      await removeQueuedJob(job.advertisingAccountId, cancelResult.removedToken)
    }
    return toSyncJob(
      job,
      await getJobAccount(input.workspaceId, job.advertisingAccountId),
    )
  },

  /** `ads.rediscoverAdAccounts` (`rediscovery.ts`); the next health read of this process shows it. */
  async requestRediscovery(
    input: Parameters<typeof requestRediscovery>[0],
  ): ReturnType<typeof requestRediscovery> {
    const result = await requestRediscovery(input)
    forgetHealthSnapshots(input.workspaceId)
    return result
  },

  async getSyncHealth(
    workspaceId: string,
    now: Date = new Date(),
    accountsPerNetwork: number = DEFAULT_HEALTH_ACCOUNTS_PER_NETWORK,
  ): Promise<SyncHealth> {
    const {
      accounts,
      states,
      insightStates,
      accountIdsWithOpenJobs,
      credentialIds,
      discoveries,
    } = await loadHealthSnapshot(workspaceId, accountsPerNetwork)
    const isSyncSwitchedOn = isAdsSyncEnabled()
    const networkStatuses = ALL_NETWORKS.map((network) => ({
      network,
      syncStatus: getNetworkSyncStatus(
        isSyncSwitchedOn,
        credentialIds.get(network) ?? null,
      ),
      discovery: summarizeDiscovery(
        discoveries.filter((row) => row.network === network),
      ),
      accountsTruncated: accounts.some(
        (account) => account.network === network && account.hasMoreInNetwork,
      ),
    }))
    const enabledNetworks = networkStatuses
      .filter((entry) => entry.syncStatus === "on")
      .map((entry) => entry.network)
    const stateByAccountId = new Map(
      states.map((state) => [state.advertisingAccountId, state]),
    )
    const insightStateByAccountId = new Map(
      insightStates.map((state) => [state.advertisingAccountId, state]),
    )
    return {
      enabled: enabledNetworks.length > 0,
      networks: enabledNetworks,
      networkStatuses,
      nextAllowedRediscoveryAt: toFutureIsoOrNull(
        latestOf(discoveries.map((row) => row.lastRequestedAt)),
        MANUAL_REDISCOVERY_COOLDOWN_MS,
        now,
      ),
      accounts: accounts.map((account) =>
        toHealthAccount({
          account,
          state: stateByAccountId.get(account.id) ?? null,
          insightState: insightStateByAccountId.get(account.id) ?? null,
          hasOpenJob: accountIdsWithOpenJobs.has(account.id),
          now,
        }),
      ),
    }
  },

  /**
   * `ads.listSyncHealthAccounts`: every account of one network with the same
   * health as `ads.getSyncHealth`, a page at a time in a stable order, for the
   * accounts past `getSyncHealth`'s per-network cap.
   */
  async listSyncHealthAccounts(
    input: {
      workspaceId: string
      network: HealthAccount["network"]
      cursor?: string | undefined
      limit?: number | undefined
    },
    now: Date = new Date(),
  ): Promise<SyncHealthAccountsPage> {
    const { workspaceId } = input
    const limit = input.limit ?? DEFAULT_HEALTH_ACCOUNTS_PAGE_SIZE
    const rows = await advertisingInventoryRepository.listAccountsForHealthPage(
      {
        workspaceId,
        network: input.network,
        afterId: input.cursor ?? null,
        limit,
      },
    )
    const page = rows.slice(0, limit)
    const accountIds = page.map((account) => account.id)
    const [states, insightStates, accountIdsWithOpenJobs] = await Promise.all([
      advertisingSyncRepository.listStates({ workspaceId, accountIds }),
      advertisingSyncRepository.listStates({
        workspaceId,
        accountIds,
        kind: "insightsDaily",
      }),
      advertisingSyncRepository.listAccountIdsWithOpenJobs({ workspaceId }),
    ])
    const stateByAccountId = new Map(
      states.map((state) => [state.advertisingAccountId, state]),
    )
    const insightStateByAccountId = new Map(
      insightStates.map((state) => [state.advertisingAccountId, state]),
    )
    return {
      accounts: page.map((account) =>
        toHealthAccount({
          account,
          state: stateByAccountId.get(account.id) ?? null,
          insightState: insightStateByAccountId.get(account.id) ?? null,
          hasOpenJob: accountIdsWithOpenJobs.has(account.id),
          now,
        }),
      ),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    }
  },
}

type SyncStateRow = Awaited<
  ReturnType<typeof advertisingSyncRepository.listStates>
>[number]
type DiscoveryRow = Awaited<
  ReturnType<typeof advertisingDiscoveryRepository.listForWorkspace>
>[number]
type HealthNetwork = SyncHealth["networkStatuses"][number]
type HealthAccount = SyncHealth["accounts"][number]

/** One account's health, the same in `getSyncHealth` and `listSyncHealthAccounts`. */
function toHealthAccount(input: {
  account: {
    network: HealthAccount["network"]
    accountKey: string
    name: string | null
    lifecycle: HealthAccount["lifecycle"]
    status: HealthAccount["status"]
  }
  state: SyncStateRow | null
  /** The account's daily insights pass; null before it has a schedule row. */
  insightState: SyncStateRow | null
  hasOpenJob: boolean
  now: Date
}): HealthAccount {
  const { account, state, insightState, hasOpenJob, now } = input
  return {
    network: account.network,
    adAccountId: account.accountKey,
    name: account.name,
    lifecycle: account.lifecycle,
    status: account.status,
    health: getSyncHealthState({ state, now }),
    pending:
      state?.status === "queued" || state?.status === "running" || hasOpenJob,
    passStatus: getPassStatus(state?.status ?? "idle", hasOpenJob),
    waitReason: getWaitReason(account.lifecycle, state),
    nextAllowedSyncAt: toFutureIsoOrNull(
      state?.lastRequestedAt ?? null,
      MANUAL_SYNC_COOLDOWN_MS,
      now,
    ),
    lastSyncedAt: toIsoOrNull(state?.lastSuccessAt ?? null),
    nextSyncAt: toIsoOrNull(state?.nextSyncAt ?? null),
    cadenceMinutes: state?.cadenceMinutes ?? null,
    lastErrorCategory: state?.lastErrorCategory ?? null,
    insights: insightState
      ? {
          health: getSyncHealthState({ state: insightState, now }),
          lastSyncedAt: toIsoOrNull(insightState.lastSuccessAt),
          nextSyncAt: toIsoOrNull(insightState.nextSyncAt),
          cadenceMinutes: insightState.cadenceMinutes,
          lastErrorCategory: insightState.lastErrorCategory ?? null,
        }
      : null,
    lastObjectCount: state?.lastObjectCount ?? null,
    lastAttemptAt: toIsoOrNull(state?.lastAttemptAt ?? null),
    lastHeartbeatAt: toIsoOrNull(state?.lastHeartbeatAt ?? null),
  }
}

const latestOf = (dates: readonly (Date | null)[]): Date | null =>
  dates.reduce<Date | null>(
    (latest, date) =>
      date && (!latest || date.getTime() > latest.getTime()) ? date : latest,
    null,
  )

/** `since + afterMs` when that is still ahead of `now`, else null. */
const toFutureIsoOrNull = (
  since: Date | null,
  afterMs: number,
  now: Date,
): string | null => {
  if (!since || since.getTime() + afterMs <= now.getTime()) {
    return null
  }
  return new Date(since.getTime() + afterMs).toISOString()
}

const getNetworkSyncStatus = (
  isSyncSwitchedOn: boolean,
  credentialId: string | null,
): HealthNetwork["syncStatus"] => {
  if (!isSyncSwitchedOn) {
    return "switchedOff"
  }
  return credentialId ? "on" : "noCredential"
}

/** An idle row whose jobs still wait was postponed by a closed gate. */
const getPassStatus = (
  status: SyncStateRow["status"],
  hasOpenJob: boolean,
): HealthAccount["passStatus"] => {
  if (status === "idle") {
    return hasOpenJob ? "postponed" : "idle"
  }
  return status
}

/** An active account without a cadence waits for budget; a postponed pass says whose gate closed. */
const getWaitReason = (
  lifecycle: HealthAccount["lifecycle"],
  state: SyncStateRow | null,
): HealthAccount["waitReason"] => {
  if (lifecycle !== "active" || !state) {
    return null
  }
  if (state.cadenceMinutes === null) {
    return "budget"
  }
  if (state.lastErrorCategory === "throttled") {
    return state.waitReason ?? "providerThrottled"
  }
  return null
}

/** One network's account listing, from its authorizations' discovery rows. */
function summarizeDiscovery(
  rows: readonly DiscoveryRow[],
): HealthNetwork["discovery"] {
  const lastAttemptAt = latestOf(rows.map((row) => row.lastAttemptAt))
  const failedRow = rows.find((row) => row.lastErrorCategory !== null)
  const waitingRows = rows.filter(
    (row) => row.status === "idle" && row.nextDiscoveryAt,
  )
  const nextAttemptAt = waitingRows.reduce<Date | null>(
    (earliest, row) =>
      row.nextDiscoveryAt &&
      (!earliest || row.nextDiscoveryAt.getTime() < earliest.getTime())
        ? row.nextDiscoveryAt
        : earliest,
    null,
  )
  const getStatus = (): HealthNetwork["discovery"]["status"] => {
    if (rows.some((row) => row.status !== "idle")) {
      return "discovering"
    }
    if (failedRow) {
      return "failed"
    }
    return lastAttemptAt ? "ok" : "notStarted"
  }
  return {
    status: getStatus(),
    lastAttemptAt: toIsoOrNull(lastAttemptAt),
    lastCompletedAt: toIsoOrNull(
      latestOf(rows.map((row) => row.lastCompletedAt)),
    ),
    lastErrorCategory: failedRow?.lastErrorCategory ?? null,
    waitReason: failedRow?.waitReason ?? null,
    nextAttemptAt: toIsoOrNull(nextAttemptAt),
  }
}

/**
 * One batch of accounts the network proved gone and whose retention has passed:
 * each goes in bounded slices. Progress is the rows removed (an account that
 * needs another slice is progress, not "nothing done"); work remains while any
 * account of the batch is not gone yet.
 */
async function purgeDeletedAccounts(now: Date): Promise<MaintenanceStepResult> {
  const tombstonedBefore = new Date(now.getTime() - TOMBSTONE_RETENTION_MS)
  const accounts = await advertisingInventoryRepository.listDeletedAccounts({
    before: tombstonedBefore,
    limit: 20,
  })
  let deletedRowCount = 0
  let hasRemainingWork = false
  for (const account of accounts) {
    const sliceResult = await advertisingSyncRepository.deleteAccountSlice({
      workspaceId: account.workspaceId,
      advertisingAccountId: account.id,
      limit: CLEANUP_BATCH_SIZE,
      now,
      tombstonedBefore,
      isAttentionEnabled: isAdsAttentionEnabled(),
    })
    deletedRowCount += sliceResult.deleted
    hasRemainingWork ||= sliceResult.isEligible && !sliceResult.gone
  }
  return { progress: deletedRowCount, hasRemainingWork }
}

/** The hourly numbers an operator watches (jobs by state, due lag, failing, stale) and the parity of a sample of workspaces. */
/** "Needs attention" numbers for the fleet log, or null when they could not be read (the log still goes out). */
async function readAttentionMetrics(now: Date) {
  try {
    return await adsAttentionRepository.getMetrics(now)
  } catch (err) {
    logger.warn({ err }, "Ads attention metrics could not be read")
    return null
  }
}

async function logFleetMetrics(now: Date, hasBacklog: boolean): Promise<void> {
  try {
    const metrics = await advertisingSyncRepository.getFleetMetrics({
      now,
      staleBefore: new Date(now.getTime() - STALE_AFTER_MS),
    })
    logger.info(
      {
        ...metrics,
        backlog: hasBacklog,
        attention: await readAttentionMetrics(now),
      },
      "Ads sync fleet metrics",
    )
    if (metrics && metrics.stale + metrics.neverSynced > 0) {
      logger.warn(
        { stale: metrics.stale, neverSynced: metrics.neverSynced },
        "Ads sync has accounts that are stale or never synced",
      )
    }
    const sampleWorkspaceIds =
      await advertisingSyncRepository.listRecentlySyncedWorkspaceIds({
        limit: PARITY_SAMPLE_SIZE,
      })
    for (const workspaceId of sampleWorkspaceIds) {
      const parityByNetwork =
        await advertisingSyncRepository.getOwnershipParity({
          workspaceId,
        })
      const gaps = parityByNetwork.filter(
        (row) =>
          row.onlyOwnership > 0 ||
          row.onlyInventory > 0 ||
          row.differentAccount > 0 ||
          row.differentCampaign > 0 ||
          row.campaignOnlyOwnership > 0 ||
          row.campaignDifferentAccount > 0,
      )
      if (gaps.length > 0) {
        logger.warn(
          { workspaceId, gaps },
          "Ads inventory differs from the ownership table",
        )
      }
    }
  } catch (err) {
    logger.warn({ err }, "Ads sync metrics could not be read")
  }
}

async function getJobAccount(
  workspaceId: string,
  advertisingAccountId: string,
) {
  const account = await advertisingInventoryRepository.findAccount({
    workspaceId,
    id: advertisingAccountId,
  })
  if (!account) {
    logger.warn(
      { workspaceId, advertisingAccountId },
      "Sync job without account",
    )
    throw adsSyncException("adAccountNotSynced")
  }
  return account
}

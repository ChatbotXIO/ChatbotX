import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

const AdsSyncJobAction = {
  discover: "discover",
  inventory: "inventory",
  insights: "insights",
  changes: "changes",
} as const

/** Finds the workspace's ad accounts on every connected network and plans their cadence. */
export type AdsSyncDiscoverJobData = {
  type: typeof AdsSyncJobAction.discover
  data: {
    workspaceId: string
    /** The workspace's queued discovery: only the job carrying it may start it. */
    token: string
  }
}

/** One inventory pass of one ad account. `jobId` is the async job a person or agent asked for, when there is one. */
export type AdsSyncInventoryJobData = {
  type: typeof AdsSyncJobAction.inventory
  data: {
    workspaceId: string
    advertisingAccountId: string
    /** The queued pass of the account: only the job carrying it may take the run. */
    queueToken: string
  }
}

/** One daily or hourly insights pass of one ad account. */
export type AdsSyncInsightsJobData = {
  type: typeof AdsSyncJobAction.insights
  data: {
    workspaceId: string
    advertisingAccountId: string
    /** `insightsDaily` or `insightsHourly`. */
    kind: string
    /** The queued pass of the account and kind: only the job carrying it may take the run. */
    queueToken: string
  }
}

/** One `change_status` poll of one Google ad account (the accelerator: brings forward what changed between inventory passes). */
export type AdsSyncChangesJobData = {
  type: typeof AdsSyncJobAction.changes
  data: {
    workspaceId: string
    advertisingAccountId: string
    /** The queued poll of the account: only the job carrying it may take the run. */
    queueToken: string
  }
}

export type AdsSyncJobData =
  | AdsSyncDiscoverJobData
  | AdsSyncInventoryJobData
  | AdsSyncInsightsJobData
  | AdsSyncChangesJobData

const ADS_SYNC_ATTEMPTS = 3
const ADS_SYNC_BACKOFF_MS = 30_000
const HOUR_SECONDS = 60 * 60

const adsSyncJobOptions = {
  ...defaultJobOptions,
  attempts: ADS_SYNC_ATTEMPTS,
  backoff: { type: "exponential", delay: ADS_SYNC_BACKOFF_MS },
  // Retained, not `true`: the id dedupes a second add of the same window.
  removeOnComplete: { age: HOUR_SECONDS, count: 10_000 },
  // A failed job stays a week (the length of a sync job's own retention) so a permanent failure is still there to read.
  removeOnFail: { age: 7 * 24 * HOUR_SECONDS, count: 5000 },
}

export const adsSyncQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<AdsSyncJobData>(queueNames.enum.adsSync, {
      connection: getQueueConnection(queueNames.enum.adsSync),
      defaultJobOptions: adsSyncJobOptions,
    })

/** One inventory job per queued pass (its token): a scan and a manual request for the same pass add the same job. BullMQ custom ids must not contain ":". */
export const adsSyncInventoryJobId = (
  advertisingAccountId: string,
  queueToken: string,
): string => `ads-sync-inv-${advertisingAccountId}-${queueToken}`

export const adsSyncInsightsJobId = (
  advertisingAccountId: string,
  kind: string,
  queueToken: string,
): string => `ads-sync-ins-${kind}-${advertisingAccountId}-${queueToken}`
export const adsSyncChangesJobId = (
  advertisingAccountId: string,
  queueToken: string,
): string => `ads-sync-chg-${advertisingAccountId}-${queueToken}`

export const adsSyncDiscoverJobId = (
  workspaceId: string,
  token: string,
): string => `ads-sync-discover-${workspaceId}-${token}`

export const buildAdsSyncInventoryJob = (
  data: AdsSyncInventoryJobData["data"],
): {
  name: typeof AdsSyncJobAction.inventory
  data: AdsSyncInventoryJobData
  opts: { jobId: string }
} => ({
  name: AdsSyncJobAction.inventory,
  data: { type: AdsSyncJobAction.inventory, data },
  opts: {
    jobId: adsSyncInventoryJobId(data.advertisingAccountId, data.queueToken),
  },
})

export const buildAdsSyncInsightsJob = (
  data: AdsSyncInsightsJobData["data"],
): {
  name: typeof AdsSyncJobAction.insights
  data: AdsSyncInsightsJobData
  opts: { jobId: string }
} => ({
  name: AdsSyncJobAction.insights,
  data: { type: AdsSyncJobAction.insights, data },
  opts: {
    jobId: adsSyncInsightsJobId(
      data.advertisingAccountId,
      data.kind,
      data.queueToken,
    ),
  },
})

export const buildAdsSyncDiscoverJob = (
  data: AdsSyncDiscoverJobData["data"],
): {
  name: typeof AdsSyncJobAction.discover
  data: AdsSyncDiscoverJobData
  opts: { jobId: string }
} => ({
  name: AdsSyncJobAction.discover,
  data: { type: AdsSyncJobAction.discover, data },
  opts: { jobId: adsSyncDiscoverJobId(data.workspaceId, data.token) },
})

export const buildAdsSyncChangesJob = (
  data: AdsSyncChangesJobData["data"],
): {
  name: typeof AdsSyncJobAction.changes
  data: AdsSyncChangesJobData
  opts: { jobId: string }
} => ({
  name: AdsSyncJobAction.changes,
  data: { type: AdsSyncJobAction.changes, data },
  opts: {
    jobId: adsSyncChangesJobId(data.advertisingAccountId, data.queueToken),
  },
})

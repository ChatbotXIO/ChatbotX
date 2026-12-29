import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

const AdsCreateJobAction = { run: "run" } as const

/**
 * One worker run of a create request (Stage 5). `dispatchCount` is the
 * outbox generation the sweep stamped on the request: a job from an older
 * generation (a late redelivery) finds the request moved on and does nothing.
 */
export type AdsCreateRunJobData = {
  type: typeof AdsCreateJobAction.run
  data: {
    workspaceId: string
    requestId: string
    dispatchCount: number
  }
}

export type AdsCreateJobData = AdsCreateRunJobData

const ADS_CREATE_ATTEMPTS = 3
const ADS_CREATE_BACKOFF_MS = 30_000
const HOUR_SECONDS = 60 * 60

const adsCreateJobOptions = {
  ...defaultJobOptions,
  attempts: ADS_CREATE_ATTEMPTS,
  backoff: { type: "exponential", delay: ADS_CREATE_BACKOFF_MS },
  removeOnComplete: { age: HOUR_SECONDS, count: 10_000 },
  // A failed job stays a week so a permanent failure is still there to read.
  removeOnFail: { age: 7 * 24 * HOUR_SECONDS, count: 5000 },
}

export const adsCreateQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<AdsCreateJobData>(queueNames.enum.adsCreate, {
      connection: getQueueConnection(queueNames.enum.adsCreate),
      defaultJobOptions: adsCreateJobOptions,
    })

/** One job per (request, dispatch generation): BullMQ custom ids must not contain ":". */
export const adsCreateRunJobId = (
  requestId: string,
  dispatchCount: number,
): string => `ads-create-${requestId}-${dispatchCount}`

export const buildAdsCreateRunJob = (
  data: AdsCreateRunJobData["data"],
): {
  name: typeof AdsCreateJobAction.run
  data: AdsCreateRunJobData
  opts: { jobId: string }
} => ({
  name: AdsCreateJobAction.run,
  data: { type: AdsCreateJobAction.run, data },
  opts: { jobId: adsCreateRunJobId(data.requestId, data.dispatchCount) },
})

import { Queue } from "bullmq"
import {
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * Temporary files ChatbotX delivers to a destination (see `TemporaryFile`). Their
 * own queue with a small concurrency and a rate limit (set on the consumer): a
 * delivery streams a file of up to 100 MB for up to 10 minutes and must never
 * take a slot of the live-messaging `integration` queue.
 */
export const TemporaryFileDeliveryJobAction = {
  upload: "upload",
  /** Deletes what a late presigned PUT left under a purged workspace's prefix. */
  sweepWorkspaceUploads: "sweepWorkspaceUploads",
} as const

export type TemporaryFileDeliveryJobUpload = {
  type: typeof TemporaryFileDeliveryJobAction.upload
  /** `inboxId` is null for a workspace-scoped purpose. */
  data: { workspaceId: string; inboxId: string | null; uploadId: string }
}

export type TemporaryFileDeliveryJobSweep = {
  type: typeof TemporaryFileDeliveryJobAction.sweepWorkspaceUploads
  data: { workspaceId: string }
}

export type TemporaryFileDeliveryJobData =
  | TemporaryFileDeliveryJobUpload
  | TemporaryFileDeliveryJobSweep

/** The one upload job a row may ever run: 3 attempts in total, retries share the job. */
export const TEMPORARY_FILE_DELIVERY_ATTEMPTS = 3
const UPLOAD_BACKOFF_MS = 30_000
const ONE_DAY_SECONDS = 24 * 60 * 60
/** A failed job is kept this long: the recovery sweep reads it, and its id keeps deduping. */
const FAILED_JOB_RETENTION_SECONDS = 7 * ONE_DAY_SECONDS
const COMPLETED_JOB_RETENTION_COUNT = 1000
const SWEEP_ATTEMPTS = 3
const SWEEP_BACKOFF_MS = 60_000
/** After the last presigned PUT signature (5 minutes) has expired. */
export const WORKSPACE_UPLOAD_SWEEP_DELAY_MS = 15 * 60 * 1000

export const temporaryFileDeliveryQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<TemporaryFileDeliveryJobData>(
      queueNames.enum.temporaryFileDelivery,
      {
        connection: getQueueConnection(queueNames.enum.temporaryFileDelivery),
      },
    )

/** What a producer needs to queue one upload; `jobId` comes from the business layer (`temporaryFileJobId`). */
export type TemporaryFileEnqueue = TemporaryFileDeliveryJobUpload["data"] & {
  jobId: string
}

/**
 * Queues one upload. The id is deduped while the job exists (retained after
 * completion for a day, after failure for seven), so a duplicate complete or a
 * recovery pass on the same generation adds nothing; a failed job stays so the
 * recovery sweep can see it and never re-send.
 */
export const enqueueTemporaryFileDelivery = async ({
  jobId,
  ...data
}: TemporaryFileEnqueue): Promise<void> => {
  await temporaryFileDeliveryQueue.add(
    TemporaryFileDeliveryJobAction.upload,
    { type: TemporaryFileDeliveryJobAction.upload, data },
    {
      jobId,
      attempts: TEMPORARY_FILE_DELIVERY_ATTEMPTS,
      backoff: { type: "exponential", delay: UPLOAD_BACKOFF_MS },
      removeOnComplete: {
        age: ONE_DAY_SECONDS,
        count: COMPLETED_JOB_RETENTION_COUNT,
      },
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
    },
  )
}

export const workspaceUploadSweepJobId = (workspaceId: string): string =>
  `temporary-file-sweep-${workspaceId}`

/**
 * The delayed sweep a workspace purge schedules: a PUT that landed after the
 * purge's own storage pass recreated an object, and the sweep deletes it once no
 * signature can still be valid. Deduped per workspace while it waits; a later
 * purge pass after it ran schedules one more, which is harmless.
 */
export const enqueueWorkspaceUploadSweep = async (
  workspaceId: string,
): Promise<void> => {
  await temporaryFileDeliveryQueue.add(
    TemporaryFileDeliveryJobAction.sweepWorkspaceUploads,
    {
      type: TemporaryFileDeliveryJobAction.sweepWorkspaceUploads,
      data: { workspaceId },
    },
    {
      jobId: workspaceUploadSweepJobId(workspaceId),
      delay: WORKSPACE_UPLOAD_SWEEP_DELAY_MS,
      attempts: SWEEP_ATTEMPTS,
      backoff: { type: "exponential", delay: SWEEP_BACKOFF_MS },
      removeOnComplete: true,
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
    },
  )
}

/** Where a job stands, as the recovery sweep needs it. */
export type TemporaryFileDeliveryJobState =
  /** No job with this id: the enqueue itself never happened. */
  | "missing"
  /** Waiting, running or backing off: it will settle the row. */
  | "live"
  /** Done without settling the row (a blocked owner's no-op); the id is kept for a day. */
  | "completed"
  /** Final failure: attempts are exhausted or the job was unrecoverable. */
  | "failed"

/** BullMQ states by what the sweep does with them; an unlisted or unknown state is treated as live. */
const JOB_STATE_BY_BULLMQ: Record<string, TemporaryFileDeliveryJobState> = {
  completed: "completed",
  failed: "failed",
}

export const getTemporaryFileDeliveryJobState = async (
  jobId: string,
): Promise<TemporaryFileDeliveryJobState> => {
  const job = await temporaryFileDeliveryQueue.getJob(jobId)
  if (!job) {
    return "missing"
  }
  return JOB_STATE_BY_BULLMQ[await job.getState()] ?? "live"
}

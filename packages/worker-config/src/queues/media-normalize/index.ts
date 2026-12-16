import { type JobsOptions, Queue } from "bullmq"
import {
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * Makes an uploaded or imported library file fit what the networks accept.
 * Its own queue,
 * consumed where ffmpeg is installed with a small concurrency: a re-encode
 * runs for minutes and must never hold the slots of chat or publishing.
 *
 * Rollout: a worker that predates this queue never consumes it, so a job added
 * by a new builder waits until a new worker starts; the row stays `processing`
 * meanwhile and the hourly sweep re-enqueues it.
 */
export const MediaNormalizeJobAction = {
  normalizeImage: "normalizeImage",
  normalizeVideo: "normalizeVideo",
} as const

export type MediaNormalizeJobAction =
  (typeof MediaNormalizeJobAction)[keyof typeof MediaNormalizeJobAction]

export type MediaNormalizeJobData = {
  data: { fileId: string; workspaceId: string }
  type: MediaNormalizeJobAction
}

/** Tries a normalization gets: a second one for a temporary error (storage, a busy machine). */
const MEDIA_NORMALIZE_ATTEMPTS = 2
const MEDIA_NORMALIZE_BACKOFF_MS = 60_000

/** One job per file. No `:` (BullMQ refuses it). */
export const mediaNormalizeJobId = (fileId: string): string =>
  `media-normalize-${fileId}`

/**
 * A job is removed as soon as it ends, finished or failed: its id dedupes only
 * while it waits or runs, so a later retry (the seller's, or the hourly sweep
 * of rows still `processing`) can add the same id again. A repeated trigger
 * after the end is harmless: the worker skips a file that is no longer
 * `processing`.
 */
export const MEDIA_NORMALIZE_JOB_OPTIONS: JobsOptions = {
  attempts: MEDIA_NORMALIZE_ATTEMPTS,
  backoff: { delay: MEDIA_NORMALIZE_BACKOFF_MS, type: "exponential" },
  removeOnComplete: true,
  removeOnFail: true,
}

export const mediaNormalizeQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<MediaNormalizeJobData>(queueNames.enum.mediaNormalize, {
      connection: getQueueConnection(queueNames.enum.mediaNormalize),
      defaultJobOptions: MEDIA_NORMALIZE_JOB_OPTIONS,
    })

/** Starts (or, while one is waiting or running, keeps) the normalization of a file. */
export async function enqueueMediaNormalize(props: {
  fileId: string
  kind: "image" | "video"
  workspaceId: string
}): Promise<void> {
  const type =
    props.kind === "video"
      ? MediaNormalizeJobAction.normalizeVideo
      : MediaNormalizeJobAction.normalizeImage
  await mediaNormalizeQueue.add(
    type,
    { data: { fileId: props.fileId, workspaceId: props.workspaceId }, type },
    { jobId: mediaNormalizeJobId(props.fileId) },
  )
}

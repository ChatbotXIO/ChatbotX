import { distributedStore } from "@chatbotx.io/redis"
import { isNoRedisEnv } from "../../lib/connection"
import {
  IntegrationJobAction,
  integrationQueue,
  type MetaReplyWatchJobData,
  type MetaReplyWatchReplayJobData,
} from "../integration"

/** How long a watch waits for a reply before its job decides. */
export const META_REPLY_WATCH_DELAY_MS = 5 * 60 * 1000
export const META_REPLY_WATCH_ATTEMPTS = 3
const REPLY_WATCH_BACKOFF_MS = 30_000
const ONE_DAY_SECONDS = 24 * 60 * 60

/** One job per thread and watch generation: a re-armed watch is a new generation, a new job. */
export const metaReplyWatchJobId = (
  contactInboxId: string,
  generation: number,
): string => `mba-reply-watch-${contactInboxId}-${generation}`

/**
 * The reply watermark a watch armed over, kept in its own short-lived key, NOT
 * read back from the job: the job's age-based `removeOnComplete` does not
 * protect it. BullMQ trims the whole completed set to the `count` of whichever
 * job finishes (the integration worker's default `{ count: 1000 }` for every job
 * that sets none), so on this busy shared queue a finished watch job can be gone
 * within seconds. A live replay needs the value for about the watch's 5 minutes
 * plus the replay's retries.
 */
const PREVIOUS_REPLY_TTL_SECONDS = 60 * 60

const previousReplyKey = (contactInboxId: string, generation: number): string =>
  `mba-reply-watch-previous-reply:${contactInboxId}:${generation}`

/**
 * Queues the watch's job, delayed by 5 minutes. Deduped by id while the job
 * exists. Completed jobs are NOT reliably kept (see `PREVIOUS_REPLY_TTL_SECONDS`),
 * so the recovery sweep may find a finished job missing and queue the watch
 * again; that is safe: a job of a settled or cleared watch ends as `stale`
 * without a take. No polling, at most one live job per thread.
 */
export const enqueueMetaReplyWatch = async (
  data: MetaReplyWatchJobData,
  opts: { delayMs?: number } = {},
): Promise<void> => {
  if (data.previousReplyAt !== undefined && !isNoRedisEnv()) {
    await distributedStore.put(
      previousReplyKey(data.contactInboxId, data.generation),
      { at: data.previousReplyAt },
      PREVIOUS_REPLY_TTL_SECONDS,
    )
  }
  await integrationQueue.add(
    IntegrationJobAction.metaReplyWatch,
    { type: IntegrationJobAction.metaReplyWatch, data },
    {
      jobId: metaReplyWatchJobId(data.contactInboxId, data.generation),
      delay: opts.delayMs ?? META_REPLY_WATCH_DELAY_MS,
      attempts: META_REPLY_WATCH_ATTEMPTS,
      backoff: { type: "exponential", delay: REPLY_WATCH_BACKOFF_MS },
      // Age only: a `count` cap on the busy integration queue would trim
      // completed jobs within seconds, and the sweep would re-queue their watches.
      removeOnComplete: { age: ONE_DAY_SECONDS },
      removeOnFail: { age: ONE_DAY_SECONDS },
    },
  )
}

/**
 * The reply watermark the watch of this generation armed over: an ISO time,
 * `null` when nothing earlier was answered, `undefined` when it is unknown (a
 * job the recovery sweep queued again, or the key expired). A later-delivered
 * earlier message of the burst is replayed only when it is after it.
 */
export const readMetaReplyWatchPreviousReplyAt = async (
  contactInboxId: string,
  generation: number,
): Promise<string | null | undefined> => {
  if (isNoRedisEnv()) {
    return
  }
  const stored = await distributedStore.get<{ at: string | null }>(
    previousReplyKey(contactInboxId, generation),
  )
  return stored ? stored.at : undefined
}

/** Whether a watch's job still exists (any state; a finished one may already be trimmed). The recovery sweep re-queues only a missing one. */
export const hasMetaReplyWatchJob = async (
  contactInboxId: string,
  generation: number,
): Promise<boolean> =>
  (await integrationQueue.getJob(
    metaReplyWatchJobId(contactInboxId, generation),
  )) !== undefined

/** Follow-up replays wait for the watch's take: retries with exponential backoff (30 s first, about 15 minutes in all), then the message is dropped. */
export const META_REPLY_WATCH_REPLAY_ATTEMPTS = 6
/** Past the watch's own 5 minutes, so the first run usually finds the take done. */
export const META_REPLY_WATCH_REPLAY_MARGIN_MS = 15_000

/** One job per stored message: a duplicate webhook or a retried standby job adds nothing. */
export const metaReplyWatchReplayJobId = (messageId: string): string =>
  `mba-reply-watch-replay-${messageId}`

/**
 * Queues the replay of a later message of a watched burst, delayed past the
 * time left on the watch.
 */
export const enqueueMetaReplyWatchReplay = async (
  data: MetaReplyWatchReplayJobData,
  opts: { delayMs: number },
): Promise<void> => {
  await integrationQueue.add(
    IntegrationJobAction.metaReplyWatchReplay,
    { type: IntegrationJobAction.metaReplyWatchReplay, data },
    {
      jobId: metaReplyWatchReplayJobId(data.replay.messageId),
      delay: opts.delayMs,
      attempts: META_REPLY_WATCH_REPLAY_ATTEMPTS,
      backoff: { type: "exponential", delay: REPLY_WATCH_BACKOFF_MS },
      // Age only: a `count` cap on the busy integration queue would trim
      // completed jobs within seconds, and the sweep would re-queue their watches.
      removeOnComplete: { age: ONE_DAY_SECONDS },
      removeOnFail: { age: ONE_DAY_SECONDS },
    },
  )
}

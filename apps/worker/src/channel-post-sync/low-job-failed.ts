import { channelPostRefreshPurposes } from "@chatbotx.io/utils/channel-post"
import {
  LowJobAction,
  type LowJobData,
  queueNames,
} from "@chatbotx.io/worker-config"
import { type Job, UnrecoverableError } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { logJobFailed } from "../lib/create-queue-worker"
import { logger } from "../lib/logger"

/**
 * A description fill failing as routine: it will be retried, or the channel
 * refused for good (`UnrecoverableError`, already warned where it happened).
 * Only a fill that ran out of attempts is an incident.
 */
const isRoutineEnrichmentFailure = (
  job: Job<LowJobData>,
  err: Error,
): boolean =>
  job.data.type === LowJobAction.refreshChannelPost &&
  job.data.data.purpose === channelPostRefreshPurposes.enum.enrich &&
  (err instanceof UnrecoverableError ||
    job.attemptsMade < (job.opts.attempts ?? 1))

/**
 * The low worker's `failed` handler. Same log as the shared default
 * ("Job has failed", error) for every job, except a post description fill with
 * attempts left or a permanent refusal: already warned about when it ran, so
 * it logs at warn. A fill that exhausted its attempts logs at error.
 */
export function handleLowJobFailed(
  job: Job<LowJobData> | undefined,
  err: Error,
): void {
  if (job && isRoutineEnrichmentFailure(job, err)) {
    logger.warn(
      {
        err: normalizeError(err),
        jobId: job.id,
        queue: queueNames.enum.low,
      },
      "Post description fill failed",
    )
    return
  }
  logJobFailed(queueNames.enum.low, job, err)
}

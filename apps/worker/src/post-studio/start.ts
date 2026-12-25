import { registerMediaUrlImporter } from "@chatbotx.io/business"
import { createMediaUrlImporter } from "@chatbotx.io/business/net/import-media-from-url"
import {
  PAGE_PROFILE_FAILED_RETRY_MS,
  type PostStudioJobData,
  queueNames,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { createQueueWorker, logJobFailed } from "../lib/create-queue-worker"
import { logger } from "../lib/logger"
import { failureHandlerOf, postStudioHandlers } from "./handlers"
import { processPostStudioJob } from "./process-job"
import { isStalledJobError } from "./stalled"

/** Longest a single model call or render may run before BullMQ considers the job stalled. */
const POST_STUDIO_LOCK_DURATION_MS = 10 * 60_000

async function onPostStudioJobFailed(
  job: Job<PostStudioJobData> | undefined,
  err: Error,
): Promise<void> {
  // An action that settles its own failures (see `postStudioFailureHandlers`).
  const handleFailure = job ? failureHandlerOf(job.name) : undefined
  if (job && handleFailure) {
    await handleFailure(job, err)
    return
  }
  // Expected here: a worker that died mid-job. The row's lease and the
  // sweeper decide what happens to it, so this is not an error.
  if (isStalledJobError(err)) {
    logger.warn(
      { err: normalizeError(err), jobId: job?.id },
      "Post studio job stalled",
    )
    return
  }
  logJobFailed(queueNames.enum.postStudio, job, err)
}

/** No side effect on import: `worker.ts` runs it alone, `heavy/worker.ts` only when `POST_STUDIO_IN_CORE`. */
export function startPostStudioWorker(): void {
  // A series run imports its product's picture from a URL (free, SSRF-guarded).
  registerMediaUrlImporter(createMediaUrlImporter(logger))
  createQueueWorker(
    queueNames.enum.postStudio,
    async (job: Job<PostStudioJobData>) => {
      const outcome = await processPostStudioJob(
        job.data,
        postStudioHandlers,
        job.attemptsMade,
      )
      if (outcome === "profileUnavailable") {
        // BullMQ reads this option on completion. Retain just the refused
        // build as a cooldown marker, including jobs queued before this change.
        job.opts.removeOnComplete = { age: PAGE_PROFILE_FAILED_RETRY_MS / 1000 }
      }
    },
    {
      concurrency: env.POST_STUDIO_WORKER_CONCURRENCY,
      lockDuration: POST_STUDIO_LOCK_DURATION_MS,
      // A stalled job fails instead of running again: paid work must not be
      // submitted twice. The row's lease and the sweeper decide what is next.
      maxStalledCount: 0,
      onFailed: onPostStudioJobFailed,
    },
  )
}

import {
  type MediaNormalizeJobData,
  queueNames,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { env } from "../env"
import { createQueueWorker } from "../lib/create-queue-worker"
import { processMediaNormalizeJob } from "./process-job"

/** A re-encode may run 30 minutes; the lock must outlive it. */
const LOCK_DURATION_MS = 35 * 60_000

/** No side effect on import: `worker.ts` runs it alone, `heavy/worker.ts` only when `MEDIA_NORMALIZE_IN_CORE`. */
export function startMediaNormalizeWorker(): void {
  createQueueWorker(
    queueNames.enum.mediaNormalize,
    async (job: Job<MediaNormalizeJobData>) => {
      await processMediaNormalizeJob(job.data, {
        attemptsMade: job.attemptsMade,
        maxAttempts: job.opts.attempts ?? 1,
      })
    },
    {
      concurrency: env.MEDIA_NORMALIZE_WORKER_CONCURRENCY,
      lockDuration: LOCK_DURATION_MS,
    },
  )
}

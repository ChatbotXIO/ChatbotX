import type { Job } from "bullmq"

/**
 * When the job was due to run: its creation time plus its delay. Identical on
 * every retry of the job (unlike the processing time), so a day derived from it
 * never changes when a retry crosses UTC midnight. A delayed job (a wait that
 * resumes tomorrow) is due on the day it was scheduled for.
 */
export const jobScheduledAt = (job: Pick<Job, "timestamp" | "opts">): Date =>
  new Date(job.timestamp + (job.opts.delay ?? 0))

/**
 * Whether BullMQ is reprocessing a job it already started once. A thrown-error
 * retry increments `attemptsMade`; a worker crash (the process dies mid-job) is
 * recovered by the stalled-job checker, which increments `stalledCounter` but
 * NOT `attemptsMade` (verified in the installed BullMQ). Both mean the previous
 * attempt may have run part of the job, so checking only `attemptsMade` would
 * miss every crash.
 */
export const isJobReprocess = (
  job: Pick<Job, "attemptsMade" | "stalledCounter">,
): boolean => job.attemptsMade > 0 || job.stalledCounter > 0

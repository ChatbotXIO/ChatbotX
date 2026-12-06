import type { Job } from "bullmq"

/**
 * When the job was due to run: its creation time plus its delay. Identical on
 * every retry of the job (unlike the processing time), so a day derived from it
 * never changes when a retry crosses UTC midnight. A delayed job (a wait that
 * resumes tomorrow) is due on the day it was scheduled for.
 */
export const jobScheduledAt = (job: Pick<Job, "timestamp" | "opts">): Date =>
  new Date(job.timestamp + (job.opts.delay ?? 0))

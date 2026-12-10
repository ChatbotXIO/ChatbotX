/** BullMQ's failure reason for a job that stalled more often than `maxStalledCount` allows. */
const STALLED_REASON = "job stalled more than allowable limit"

export const isStalledJobError = (err: Error): boolean =>
  err.message === STALLED_REASON

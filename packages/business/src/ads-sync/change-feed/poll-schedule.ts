/**
 * When the next `change_status` poll of an account happens. Adaptive: a poll
 * that found changes is followed soon (the account is active), an empty one
 * doubles the wait up to a ceiling, so idle accounts cost a handful of
 * operations a day. A poll can only beat the scheduled inventory pass while
 * its interval is shorter than the pass's cadence.
 */
export const MIN_POLL_MINUTES = 10
export const MAX_POLL_MINUTES = 240

/** Re-check of work that cannot run now (no credential, switched off, no inventory yet). */
export const RECHECK_MINUTES = 60
/** A full pass is running: the targeted write would be refused, look again soon. */
export const FULL_PASS_BUSY_MINUTES = 2
/** First wait after a failure; doubles per attempt, never a permanent stop. */
const FAILURE_BACKOFF_BASE_MINUTES = 5
const FAILURE_BACKOFF_MAX_MINUTES = 60

export const getNextPollIntervalMinutes = (input: {
  currentMinutes: number
  foundChanges: boolean
}): number =>
  input.foundChanges
    ? MIN_POLL_MINUTES
    : Math.min(
        MAX_POLL_MINUTES,
        Math.max(MIN_POLL_MINUTES, input.currentMinutes * 2),
      )

/** True when polling every `intervalMinutes` cannot be faster than the scheduled pass. */
export const isPollSlowerThanSchedule = (input: {
  intervalMinutes: number
  inventoryCadenceMinutes: number
}): boolean => input.intervalMinutes >= input.inventoryCadenceMinutes

export const getFailureBackoffMinutes = (attempts: number): number =>
  Math.min(
    FAILURE_BACKOFF_MAX_MINUTES,
    FAILURE_BACKOFF_BASE_MINUTES * 2 ** Math.max(0, attempts - 1),
  )

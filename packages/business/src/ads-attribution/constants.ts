/** A contact quiet for this long is starting a new conversation when they write. */
export const CONVERSATION_QUIET_MS = 7 * 24 * 60 * 60 * 1000

/** How many calendar months of facts are kept. */
export const FACT_RETENTION_MONTHS = 25

/** The oldest instant a fact is kept for: outcomes before it are deleted and never recorded. */
export const factRetentionCutoff = (now: Date = new Date()): Date => {
  // Day clamped to the target month's length: 31 March minus 25 months is 29 February.
  const cutoff = new Date(now)
  cutoff.setUTCDate(1)
  cutoff.setUTCMonth(cutoff.getUTCMonth() - FACT_RETENTION_MONTHS)
  const monthLength = new Date(
    Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0),
  ).getUTCDate()
  cutoff.setUTCDate(Math.min(now.getUTCDate(), monthLength))
  return cutoff
}

/** Facts of this age or newer can still change when a click is detected late. */
export const PROVISIONAL_WINDOW_MS = 72 * 60 * 60 * 1000

/**
 * Orders created this long before the first order recount ran still count:
 * that job runs a moment after the order that queued it was stored.
 */
export const ORDERS_COUNTED_GRACE_MS = 60 * 1000

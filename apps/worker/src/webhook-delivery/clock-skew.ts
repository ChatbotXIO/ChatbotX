/**
 * Longest gap between "now" on this worker and a due time on the database
 * treated as clock skew (more than the enqueue slack). A longer gap means the
 * job is stale: what it was for was rescheduled since and has its own wake-up.
 */
export const MAX_CLOCK_SKEW_MS = 5000

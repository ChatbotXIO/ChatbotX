import { env } from "../env"

/** The lease outlives the request by this much, so a slow endpoint cannot have its row taken mid-request. */
const LEASE_MARGIN_SECONDS = 10

/** The longest an attempt that already started can still run. */
export const DELIVERY_LEASE_SECONDS =
  Math.ceil(env.WEBHOOK_DELIVERY_TIMEOUT_MS / 1000) + LEASE_MARGIN_SECONDS

/**
 * Longest gap between "now" on this worker and a due time on the database
 * treated as clock skew (more than the enqueue slack). A longer gap means the
 * job is stale: what it was for was rescheduled since and has its own wake-up.
 */
export const MAX_CLOCK_SKEW_MS = 5000

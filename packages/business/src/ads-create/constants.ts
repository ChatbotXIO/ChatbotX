/** A worker owns a request this long without renewing; it renews every `LEASE_RENEW_MS`. */
export const LEASE_MS = 2 * 60_000
export const LEASE_RENEW_MS = 30_000

/** A dispatch the queue never picked up is re-dispatched after this long. */
export const REDISPATCH_AFTER_MS = 2 * 60_000

/** Requests one sweep hands to the queue. */
export const DISPATCH_BATCH_SIZE = 50

/** A refused-but-retryable send is repeated this many times, then a person must resume it. */
export const MAX_SEND_ATTEMPTS = 5

/** Delay before the next try of a step: grows with the attempts and the empty reads (30 s, 1 min, 2 min ... up to 15 min). */
export const backoffMs = (count: number): number =>
  Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, count - 1))

/** Reads and waits go on this long after the first unresolved step, then the request waits for a person ("look again"). */
export const POLLING_HORIZON_MS = 24 * 60 * 60_000

/** The writes switch is off: the request is looked at again after this long (reads still run). */
export const KILL_SWITCH_RETRY_MS = 15 * 60_000

/**
 * The screen only: how long after the first send an object that two reads did
 * not find is called "not found yet". It never permits a send (silence is not
 * proof the object does not exist).
 */
export const NOT_FOUND_YET_AFTER_MS = 10 * 60_000
export const NOT_FOUND_YET_EMPTY_READS = 2

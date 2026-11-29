const MS_PER_MINUTE = 60 * 1000
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE

/** A pending event past this age with no live job is considered stranded. */
export const STRANDED_PENDING_AFTER_MS = 10 * MS_PER_MINUTE
/** A lease older than this belongs to a crashed worker. */
export const STALE_CLAIM_AFTER_MS = 15 * MS_PER_MINUTE
/** Meta's attribution window: an event still unsent after this is not worth sending. */
export const PENDING_EXPIRES_AFTER_MS = 7 * MS_PER_DAY
/** Rows read per window per sweep run. */
export const SWEEP_LIMIT = 200

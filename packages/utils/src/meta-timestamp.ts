/**
 * Magnitude that tells Unix seconds from milliseconds in a Meta webhook
 * timestamp. Seconds stay below it until the year 5138; milliseconds pass it
 * in 1973. Any real event is on one side of it.
 */
export const META_TIMESTAMP_MS_THRESHOLD = 100_000_000_000

/**
 * A Meta webhook timestamp as a Date. Meta documents milliseconds, but some
 * deliveries carry Unix seconds, which read as milliseconds land in January
 * 1970. The unit is told by magnitude (`META_TIMESTAMP_MS_THRESHOLD`). Accepts
 * a number or a numeric string; anything unusable (missing, non-numeric, zero
 * or negative) returns `now`. Not floored: the caller decides the resolution.
 */
export const metaTimestampToDate = (
  value: unknown,
  now: Date = new Date(),
): Date => {
  const raw = typeof value === "string" ? Number(value) : value
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return now
  }
  return new Date(raw < META_TIMESTAMP_MS_THRESHOLD ? raw * 1000 : raw)
}

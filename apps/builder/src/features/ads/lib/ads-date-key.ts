/**
 * Ads `from`/`to` URL params are date-only "YYYY-MM-DD" keys. The date range
 * filter emits `Date`s at LOCAL day boundaries, so a key is formatted from the
 * LOCAL calendar components (`toISOString()` would shift the day in non-UTC
 * zones); format and parse are a matched pair. The Ads pages read those days in
 * the report's timezone (`zonedRangeInstants`), not the viewer's.
 */

import {
  zonedDayEnd,
  zonedDayStart,
} from "@chatbotx.io/business/ads-analytics/date-range"

const pad = (value: number): string => String(value).padStart(2, "0")

/** Local calendar day of a `Date` as a "YYYY-MM-DD" key. */
export function toLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Parses a "YYYY-MM-DD" key back to LOCAL midnight of that calendar day. */
export function parseLocalDateKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(year, month - 1, day)
}

/**
 * The instants a "YYYY-MM-DD" range covers in `timezone`: local midnight of
 * `from` through the last local millisecond of `to`.
 */
export function zonedRangeInstants(
  range: { from: string; to: string },
  timezone: string,
): { since: Date; until: Date } {
  return {
    since: zonedDayStart(range.from, timezone),
    until: zonedDayEnd(range.to, timezone),
  }
}

/**
 * Today in `timezone`, as LOCAL midnight of that calendar day, so the local-day
 * range helpers count the workspace's days instead of the viewer's.
 */
export function zonedToday(timezone: string, now = new Date()): Date {
  const key = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now)
  return parseLocalDateKey(key)
}

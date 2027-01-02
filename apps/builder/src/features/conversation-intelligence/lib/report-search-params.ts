import { addDays, differenceInCalendarDays, subDays, subYears } from "date-fns"
import { formatInTimeZone, fromZonedTime } from "date-fns-tz"
import { parseAsString, parseAsStringEnum } from "nuqs/server"
import { sharedFilterParsers } from "@/features/analytics/lib/shared-filter-params"
import { fromDayKey, toDayKey } from "@/features/post-analytics/lib/day-range"

export const reportTabs = [
  "outcomes",
  "issues",
  "commitments",
  "business",
] as const
export const reportParsers = {
  ...sharedFilterParsers,
  from: parseAsString,
  to: parseAsString,
  tab: parseAsStringEnum([...reportTabs]).withDefault("outcomes"),
}

export function reportWindow(
  from: string | null,
  to: string | null,
  timezone: string,
  now = new Date(),
) {
  const today = fromDayKey(formatInTimeZone(now, timezone, "yyyy-MM-dd"))
  if (!today) {
    throw new RangeError("Invalid workspace date")
  }
  const start = fromDayKey(from)
  const end = fromDayKey(to)
  const valid =
    (from === null && to === null) ||
    !!(
      start &&
      end &&
      toDayKey(start) === from &&
      toDayKey(end) === to &&
      start <= end &&
      start >= subYears(today, 2) &&
      differenceInCalendarDays(end, start) < 90
    )
  const range = {
    from: valid && start ? start : subDays(today, 6),
    to: valid && end ? end : today,
  }
  return {
    valid,
    today,
    range,
    from: fromZonedTime(toDayKey(range.from), timezone),
    to: fromZonedTime(toDayKey(addDays(range.to, 1)), timezone),
  }
}

import { formatInTimeZone, fromZonedTime } from "date-fns-tz"
import { inboxFilterViolations, MAX_RANGE_DAYS } from "../schema/query"
import type { DateFilterFields } from "./conversation-filter-url"

/**
 * The maths of the inbox Date popover. A range is picked as calendar days
 * (`yyyy-MM-dd`, both ends included) and sent as two instants: the start of
 * the first day and the start of the day after the last one (the list's `to`
 * is exclusive), both read in the viewer's timezone. Days are plain strings, so
 * the maths never depends on the machine's own timezone, and the instants come
 * from the zone's rules, so a day with a daylight-saving change is 23 or 25
 * hours long rather than 24.
 */

/** A range of calendar days, both ends included. */
export type DayRange = { from: string; to: string }

export const DATE_PRESETS = [
  "today",
  "yesterday",
  "thisWeek",
  "lastWeek",
  "last7",
  "last30",
  "last60",
  "thisMonth",
  "lastMonth",
] as const

export type DatePreset = (typeof DATE_PRESETS)[number]

/** The hours of a day: the window of a whole day is no window. */
export const FULL_DAY_HOURS = { from: 0, to: 24 } as const

const DAY_FORMAT = "yyyy-MM-dd"
const OFFSET_DATE_TIME_FORMAT = "yyyy-MM-dd'T'HH:mm:ssxxx"
const MONDAY = 1
const DAYS_PER_WEEK = 7
const DAY_KEY_LENGTH = "yyyy-MM-dd".length
const MONTH_KEY_LENGTH = "yyyy-MM-".length

/** The timezone of the browser, which the day boundaries and the hour window are read in. */
export const browserTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

/** A day as a UTC date, so day arithmetic never meets a daylight-saving change. */
const toUtcDate = (day: string): Date => new Date(`${day}T00:00:00Z`)

/** The day `days` days after `day` (before it when negative). */
export const shiftDay = (day: string, days: number): string => {
  const shifted = toUtcDate(day)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, DAY_KEY_LENGTH)
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** How many calendar days a range covers, both ends included. */
export const dayCount = (range: DayRange): number =>
  Math.round(
    (toUtcDate(range.to).getTime() - toUtcDate(range.from).getTime()) /
      MS_PER_DAY,
  ) + 1

/** The calendar day it is `now` in `timeZone`. */
const dayOf = (now: Date, timeZone: string): string =>
  formatInTimeZone(now, timeZone, DAY_FORMAT)

const startOfWeek = (day: string): string => {
  const sinceMonday =
    (toUtcDate(day).getUTCDay() - MONDAY + DAYS_PER_WEEK) % DAYS_PER_WEEK
  return shiftDay(day, -sinceMonday)
}

const startOfMonth = (day: string): string =>
  `${day.slice(0, MONTH_KEY_LENGTH)}01`

/**
 * The days of a preset as of `now` in `timeZone`. Weeks start on Monday and
 * "last N days" ends today and counts it. A period that is still running ends
 * today: the list has nothing from the future to show.
 */
export const presetDayRange = (
  preset: DatePreset,
  now: Date,
  timeZone: string,
): DayRange => {
  const today = dayOf(now, timeZone)
  const lastDays = (days: number): DayRange => ({
    from: shiftDay(today, 1 - days),
    to: today,
  })
  switch (preset) {
    case "today":
      return { from: today, to: today }
    case "yesterday": {
      const yesterday = shiftDay(today, -1)
      return { from: yesterday, to: yesterday }
    }
    case "thisWeek":
      return { from: startOfWeek(today), to: today }
    case "lastWeek": {
      const from = shiftDay(startOfWeek(today), -DAYS_PER_WEEK)
      return { from, to: shiftDay(from, DAYS_PER_WEEK - 1) }
    }
    case "last7":
      return lastDays(DAYS_PER_WEEK)
    case "last30":
      return lastDays(30)
    case "last60":
      return lastDays(60)
    case "thisMonth":
      return { from: startOfMonth(today), to: today }
    case "lastMonth": {
      const to = shiftDay(startOfMonth(today), -1)
      return { from: startOfMonth(to), to }
    }
    default:
      return preset satisfies never
  }
}

/** The preset that stands for exactly these days, or `null`. */
export const presetOfRange = (
  range: DayRange,
  now: Date,
  timeZone: string,
): DatePreset | null =>
  DATE_PRESETS.find((preset) => {
    const days = presetDayRange(preset, now, timeZone)
    return days.from === range.from && days.to === range.to
  }) ?? null

/** The instant a day starts at in `timeZone`, written with the zone's UTC offset. */
const startOfDayInTimeZone = (day: string, timeZone: string): string =>
  formatInTimeZone(
    fromZonedTime(`${day}T00:00:00`, timeZone),
    timeZone,
    OFFSET_DATE_TIME_FORMAT,
  )

/**
 * The `from` and `to` the list takes for these days: the start of the first
 * day, and the start of the day after the last (the end of that day, since `to`
 * is exclusive). The next day is found on the calendar, not by adding 24 hours.
 */
export const dayRangeToInstants = (
  range: DayRange,
  timeZone: string,
): { from: string; to: string } => ({
  from: startOfDayInTimeZone(range.from, timeZone),
  to: startOfDayInTimeZone(shiftDay(range.to, 1), timeZone),
})

/**
 * The days an applied range covers in `timeZone`, to show it again in the
 * popover: the day of `from` to the day of the last instant before `to`.
 */
export const instantsToDayRange = (
  from: string,
  to: string,
  timeZone: string,
): DayRange => {
  const first = dayOf(new Date(from), timeZone)
  const last = dayOf(new Date(new Date(to).getTime() - 1), timeZone)
  return { from: first, to: last < first ? first : last }
}

/** What the popover holds before "Filter" is pressed. */
export type DateDraft = {
  field: NonNullable<DateFilterFields["dateField"]>
  range: DayRange
  /** The hour window; the whole day is no window. */
  hours: readonly [number, number]
}

/**
 * The date fields of the list for a draft. The hour window and the timezone it
 * is read in are sent together, and only when the window is narrower than the
 * day.
 */
export const dateFilterOf = (
  { field, hours, range }: DateDraft,
  timeZone: string,
): DateFilterFields => {
  const [hourFrom, hourTo] = hours
  const hasWindow = !(
    hourFrom === FULL_DAY_HOURS.from && hourTo === FULL_DAY_HOURS.to
  )
  return {
    dateField: field,
    ...dayRangeToInstants(range, timeZone),
    hourFrom: hasWindow ? hourFrom : undefined,
    hourTo: hasWindow ? hourTo : undefined,
    timezone: hasWindow ? timeZone : undefined,
  }
}

/** Why the list would refuse a date filter. */
export type DateFilterIssue =
  | "updatedSpan"
  | "hoursSpan"
  | "clockChangeSpan"
  | "invalid"

/**
 * The list's own rules applied to a date filter, so the popover refuses what
 * the list would answer with a 422: a range that is too long for Updated or an
 * hour window, a `to` that is not after `from`, an empty hour window. The
 * limit is in hours, so a range of at most 92 calendar days can still be over
 * it when a clock change adds an hour; that one is told apart so the message
 * does not claim the range is more than 92 days.
 */
export const dateFilterIssue = (
  fields: DateFilterFields,
  range: DayRange,
): DateFilterIssue | null => {
  const violations = inboxFilterViolations({
    ...fields,
    from: fields.from ? new Date(fields.from) : undefined,
    to: fields.to ? new Date(fields.to) : undefined,
  })
  if (violations.length === 0) {
    return null
  }
  if (violations.some((rule) => rule.path === "to")) {
    if (dayCount(range) <= MAX_RANGE_DAYS) {
      return "clockChangeSpan"
    }
    return fields.dateField === "updated" ? "updatedSpan" : "hoursSpan"
  }
  return "invalid"
}

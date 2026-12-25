import { formatInTimeZone } from "date-fns-tz"
import { z } from "zod"
import { zonedDayStart } from "../ads-analytics/date-range"

export const timeBucketUnits = z.enum(["hour", "day", "week", "month", "year"])
export type TimeBucketUnit = z.infer<typeof timeBucketUnits>

export type TimeBucket = { start: Date; end: Date }

const QUARTER_HOUR_MS = 15 * 60 * 1000

/**
 * Whether a bucket starts at `at`: a local hour, or the instant the clock
 * changes its offset (a change by 30 minutes starts a bucket of its own).
 */
const isHourBoundary = (at: Date, timezone: string): boolean =>
  Number(formatInTimeZone(at, timezone, "m")) === 0 ||
  formatInTimeZone(at, timezone, "xxx") !==
    formatInTimeZone(new Date(at.getTime() - 1), timezone, "xxx")

/**
 * Hour starts after `from` and before `to`; a repeated hour is two buckets.
 * Offsets and their changes sit on quarter hours, so the scan steps by 15 minutes.
 */
const hourBoundaries = (from: Date, to: Date, timezone: string): Date[] => {
  const boundaries: Date[] = []
  let at = new Date(
    Math.floor(from.getTime() / QUARTER_HOUR_MS) * QUARTER_HOUR_MS,
  )
  for (;;) {
    at = new Date(at.getTime() + QUARTER_HOUR_MS)
    if (at >= to) {
      return boundaries
    }
    if (isHourBoundary(at, timezone)) {
      if (boundaries.length >= MAX_BUCKETS) {
        throw new Error("Too many time buckets")
      }
      boundaries.push(at)
    }
  }
}

/**
 * The first instant of the local day `key`. A midnight skipped by a clock
 * change starts the day at the first instant that exists; a repeated one at
 * its first occurrence.
 */
const dayStart = (key: string, timezone: string): Date => {
  const localDate = (at: Date) => formatInTimeZone(at, timezone, "yyyy-MM-dd")
  let start = zonedDayStart(key, timezone)
  while (localDate(start) < key) {
    start = new Date(start.getTime() + QUARTER_HOUR_MS)
  }
  // A midnight repeated by a clock change starts the day at its first one.
  while (localDate(new Date(start.getTime() - QUARTER_HOUR_MS)) === key) {
    start = new Date(start.getTime() - QUARTER_HOUR_MS)
  }
  return start
}

const keyToUtc = (key: string): Date => new Date(`${key}T00:00:00.000Z`)

const HOURS_PER_DAY = 24

/**
 * The first instant of hour `hour` (0-24) of the local day `key`: the first
 * instant whose local date and hour reach it. A skipped hour starts at the
 * next instant that exists, a repeated one at its first occurrence, and 24 is
 * the first instant of the next day.
 */
const hourStart = (key: string, hour: number, timezone: string): Date => {
  if (hour >= HOURS_PER_DAY) {
    return dayStart(nextKey("day", key), timezone)
  }
  const target = `${key} ${String(hour).padStart(2, "0")}`
  let at = dayStart(key, timezone)
  while (formatInTimeZone(at, timezone, "yyyy-MM-dd HH") < target) {
    at = new Date(at.getTime() + QUARTER_HOUR_MS)
  }
  return at
}

/**
 * The instants local days `from` through `to` cover in `timezone`, from hour
 * `fromHour` of `from` (inclusive) to hour `toHour` of `to` (exclusive; 24 is
 * the first instant of the next day), whatever a clock change does to them.
 */
export const localHoursInstants = (
  range: { from: string; to: string; fromHour: number; toHour: number },
  timezone: string,
): { from: Date; to: Date } => ({
  from: hourStart(range.from, range.fromHour, timezone),
  to: hourStart(range.to, range.toHour, timezone),
})

/** More than any valid report has: 31 days of hours, or 366 days, plus clock changes. */
const MAX_BUCKETS = 800

const keyOf = (date: Date): string => date.toISOString().slice(0, 10)

/** The first local day of the day, Monday-based week, month or year `key` is in. */
const floorKey = (
  unit: Exclude<TimeBucketUnit, "hour">,
  key: string,
): string => {
  const date = keyToUtc(key)
  switch (unit) {
    case "day": {
      return key
    }
    case "week": {
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
      return keyOf(date)
    }
    case "month": {
      return `${key.slice(0, 8)}01`
    }
    case "year": {
      return `${key.slice(0, 5)}01-01`
    }
    default: {
      const unhandled: never = unit
      throw new Error(`Unknown bucket unit: ${String(unhandled)}`)
    }
  }
}

const nextKey = (
  unit: Exclude<TimeBucketUnit, "hour">,
  key: string,
): string => {
  const date = keyToUtc(key)
  switch (unit) {
    case "day": {
      date.setUTCDate(date.getUTCDate() + 1)
      break
    }
    case "week": {
      date.setUTCDate(date.getUTCDate() + 7)
      break
    }
    case "month": {
      date.setUTCMonth(date.getUTCMonth() + 1)
      break
    }
    case "year": {
      date.setUTCFullYear(date.getUTCFullYear() + 1)
      break
    }
    default: {
      const unhandled: never = unit
      throw new Error(`Unknown bucket unit: ${String(unhandled)}`)
    }
  }
  return keyOf(date)
}

/** Local midnights after `from` and before `to`. */
const dayBoundaries = (
  unit: Exclude<TimeBucketUnit, "hour">,
  from: Date,
  to: Date,
  timezone: string,
): Date[] => {
  const boundaries: Date[] = []
  let key = floorKey(unit, formatInTimeZone(from, timezone, "yyyy-MM-dd"))
  let previous = from
  // The calendar key always moves forward; the cap stops a bad date from
  // looping forever.
  for (let steps = 0; steps < MAX_BUCKETS; steps++) {
    const start = dayStart(key, timezone)
    if (start >= to) {
      return boundaries
    }
    // A day skipped by a date-line change has the same start as the next one.
    if (start > previous) {
      boundaries.push(start)
      previous = start
    }
    key = nextKey(unit, key)
  }
  throw new Error("Too many time buckets")
}

/**
 * The buckets of `[from, to)` in `timezone`, oldest first. A bucket starts at
 * a local hour, midnight, Monday, first of the month or first of the year, so
 * a day with a clock change is shorter or longer, never split or skipped.
 * The first and last bucket are cut to `[from, to)`.
 */
export const buildTimeBuckets = (input: {
  from: Date
  to: Date
  unit: TimeBucketUnit
  timezone: string
}): TimeBucket[] => {
  const { from, to, unit, timezone } = input
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    to <= from
  ) {
    throw new Error("Time buckets need a valid range")
  }
  const boundaries =
    unit === "hour"
      ? hourBoundaries(from, to, timezone)
      : dayBoundaries(unit, from, to, timezone)
  const starts = [from, ...boundaries]
  return starts.map((start, index) => ({
    start,
    end: starts[index + 1] ?? to,
  }))
}

/** `[from, to)` widened to whole local days, with the first and last day (inclusive) as date keys. */
export type WholeLocalDays = {
  from: Date
  to: Date
  firstDay: string
  lastDay: string
}

/**
 * `[from, to)` rounded out to whole days of `timezone`: `from` down to the
 * start of its day, `to` up to the start of the next day (a `to` already at
 * the start of a day stays).
 */
export const wholeLocalDays = (
  range: { from: Date; to: Date },
  timezone: string,
): WholeLocalDays => {
  const firstDay = formatInTimeZone(range.from, timezone, "yyyy-MM-dd")
  const lastDay = formatInTimeZone(
    new Date(range.to.getTime() - 1),
    timezone,
    "yyyy-MM-dd",
  )
  return {
    from: dayStart(firstDay, timezone),
    to: dayStart(nextKey("day", lastDay), timezone),
    firstDay,
    lastDay,
  }
}

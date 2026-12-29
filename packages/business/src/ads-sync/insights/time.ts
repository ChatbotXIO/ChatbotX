import type { InsightWindow } from "./types"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

/** True for a time zone Intl knows (an IANA name, or `Etc/GMT+3`); false for null, empty and unknown names. */
export function isValidTimeZone(timeZone: string | null): timeZone is string {
  if (!timeZone) {
    return false
  }
  try {
    formatterOf(timeZone)
    return true
  } catch {
    return false
  }
}

type LocalParts = {
  date: string
  hour: number
  minute: number
  second: number
}

function localPartsOf(instant: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(
    formatterOf(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  )
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

/** The account-local calendar day of an instant. */
export const localDateOf = (instant: Date, timeZone: string): string =>
  localPartsOf(instant, timeZone).date

/** `YYYY-MM-DD` shifted by whole days (calendar arithmetic: no zone involved). */
export const shiftLocalDate = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10)

/** Whole days from `from` to `to` (`to - from`). */
export const diffLocalDates = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  )

export const isLocalDate = (value: string): boolean =>
  LOCAL_DATE_PATTERN.test(value)

/**
 * The UTC instant of an account-local wall time (a day and an hour, minutes
 * zero). A wall time that happens twice (the clocks go back) is its FIRST
 * occurrence; one that does not exist (the clocks go forward) is null.
 */
export function localTimeToUtc(
  date: string,
  hour: number,
  timeZone: string,
): Date | null {
  const wallMs = Date.parse(`${date}T00:00:00Z`) + hour * HOUR_MS
  // The offset in force around the wall time decides the instant; try the offsets either side of it.
  const candidates = new Set<number>()
  for (const probeMs of [wallMs - DAY_MS, wallMs, wallMs + DAY_MS]) {
    const probe = localPartsOf(new Date(probeMs), timeZone)
    const probeWallMs =
      Date.parse(`${probe.date}T00:00:00Z`) +
      probe.hour * HOUR_MS +
      probe.minute * 60_000 +
      probe.second * 1000
    // Offset = wall clock minus instant.
    candidates.add(probeWallMs - probeMs)
  }
  const instants = [...candidates]
    .map((offsetMs) => new Date(wallMs - offsetMs))
    .filter((instant) => {
      const parts = localPartsOf(instant, timeZone)
      return (
        parts.date === date &&
        parts.hour === hour &&
        parts.minute === 0 &&
        parts.second === 0
      )
    })
    .sort((a, b) => a.getTime() - b.getTime())
  return instants[0] ?? null
}

/** Midnight of an account-local day, as a UTC instant (a day whose midnight is skipped starts at its first existing hour). */
export function localDayStartUtc(date: string, timeZone: string): Date {
  for (let hour = 0; hour < 24; hour += 1) {
    const instant = localTimeToUtc(date, hour, timeZone)
    if (instant) {
      return instant
    }
  }
  throw new Error(`No instant of ${date} exists in ${timeZone}`)
}

/** The start of the account-local hour an instant is in. */
export function localHourStartUtc(instant: Date, timeZone: string): Date {
  const parts = localPartsOf(instant, timeZone)
  return localTimeToUtc(parts.date, parts.hour, timeZone) ?? instant
}

/** `[start, end)` in UTC of a window of account-local days. */
export function windowBoundsUtc(
  window: InsightWindow,
  timeZone: string,
): { startUtc: Date; endUtc: Date } {
  return {
    startUtc: localDayStartUtc(window.from, timeZone),
    endUtc: localDayStartUtc(shiftLocalDate(window.to, 1), timeZone),
  }
}

/** `date` minus whole calendar months in UTC; a day the target month lacks becomes its last day (what the retention policy's interval arithmetic does). */
export function subtractUtcMonths(date: Date, months: number): Date {
  const result = new Date(date)
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() - months)
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate()
  result.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return result
}

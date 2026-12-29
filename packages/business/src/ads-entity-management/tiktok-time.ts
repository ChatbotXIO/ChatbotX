/**
 * The advertiser's own day, for the two TikTok budget rules that depend on it:
 * a daily ad group budget is scheduled for 00:00 the next day, and the budget
 * endpoint is locked from 23:55 to 00:00 (both "in the account's time zone",
 * docs only, not checked on a real account). The zone is the IANA name
 * `/advertiser/info/` returns; a zone the runtime does not know is `null` and
 * the caller refuses, never guesses a zone.
 */

const LOCK_FROM_MINUTE_OF_DAY = 23 * 60 + 55
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const SKIP_STEP_MS = 15 * MINUTE_MS
const MAX_SKIP_STEPS = 12

type WallClock = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const formatterOf = (timeZone: string): Intl.DateTimeFormat | null => {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
  } catch {
    return null
  }
}

function wallClockOf(
  formatter: Intl.DateTimeFormat,
  instantMs: number,
): WallClock {
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(instantMs))
      .map((part) => [part.type, Number(part.value)]),
  )
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  }
}

/** The zone's offset from UTC at an instant, in milliseconds (whole seconds). */
function offsetMs(formatter: Intl.DateTimeFormat, instantMs: number): number {
  const wall = wallClockOf(formatter, instantMs)
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  )
  return asUtc - Math.floor(instantMs / 1000) * 1000
}

export type AdvertiserDay = {
  /** Within 23:55-00:00 of the advertiser's day: the budget endpoint is locked. */
  isLocked: boolean
  /** The next 00:00 of the advertiser's day, as an instant. */
  nextMidnight: Date
}

/** The advertiser's day at `now`; null when the zone is not one the runtime knows. */
export function advertiserDayOf(
  timeZone: string | null,
  now: Date,
): AdvertiserDay | null {
  const formatter = timeZone ? formatterOf(timeZone) : null
  if (!formatter) {
    return null
  }
  const nowMs = now.getTime()
  const wall = wallClockOf(formatter, nowMs)
  const minuteOfDay = wall.hour * 60 + wall.minute
  // Local 00:00 of the next calendar day, then back to the instant it names:
  // the zone's offset is read at the guess and again at the result (a day with a clock change).
  const localMidnight = Date.UTC(wall.year, wall.month - 1, wall.day + 1)
  let instant = localMidnight - offsetMs(formatter, localMidnight - DAY_MS / 2)
  instant = localMidnight - offsetMs(formatter, instant)
  // A zone whose clock skips 00:00 (it jumps from 23:59 to 01:00): the day starts at the first instant that is on the new date.
  const target = new Date(localMidnight)
  const isOnDate = (ms: number): boolean => {
    const at = wallClockOf(formatter, ms)
    return (
      at.year === target.getUTCFullYear() &&
      at.month === target.getUTCMonth() + 1 &&
      at.day === target.getUTCDate()
    )
  }
  for (let step = 0; !isOnDate(instant) && step < MAX_SKIP_STEPS; step += 1) {
    instant += SKIP_STEP_MS
  }
  return {
    isLocked: minuteOfDay >= LOCK_FROM_MINUTE_OF_DAY,
    nextMidnight: new Date(instant),
  }
}

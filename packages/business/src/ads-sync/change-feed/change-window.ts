/**
 * Time windows of the Google `change_status` poll. Windows are half-open UTC
 * ranges `[from, to)` of whole seconds; Google filters in the account's time
 * zone (https://developers.google.com/google-ads/api/docs/query/date-ranges),
 * so a window is turned into account-local `yyyy-MM-dd HH:mm:ss` only to ask.
 * The watermark itself never reads a time Google sends back.
 */
export type ChangeWindow = { from: Date; to: Date }

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** A change can show up to 3 minutes late (https://developers.google.com/google-ads/api/docs/change-status). */
export const CHANGE_STATUS_LAG_MS = 3 * MINUTE_MS
/** The next window starts this far before the last completed one: a late-visible change is still inside it. */
export const CHANGE_WINDOW_OVERLAP_MS = 5 * MINUTE_MS
/** Google only answers for the past 90 days; a watermark older than this is not polled, it is reconciled. */
export const MAX_CHANGE_LOOKBACK_MS = 80 * DAY_MS
/** A repeated or skipped local hour never shifts by more than this. */
const MAX_LOCAL_OFFSET_SHIFT_MS = 3 * HOUR_MS

const floorToSecond = (ms: number): number =>
  Math.floor(ms / SECOND_MS) * SECOND_MS

/** The window a poll started at `now` asks for, after the watermark `completedThrough`. */
export function buildChangeWindow(input: {
  completedThrough: Date
  now: Date
}): ChangeWindow {
  return {
    from: new Date(
      floorToSecond(
        input.completedThrough.getTime() - CHANGE_WINDOW_OVERLAP_MS,
      ),
    ),
    to: new Date(floorToSecond(input.now.getTime() - CHANGE_STATUS_LAG_MS)),
  }
}

export const isWindowTooOld = (window: ChangeWindow, now: Date): boolean =>
  now.getTime() - window.from.getTime() > MAX_CHANGE_LOOKBACK_MS

/** Cuts a window in two at a whole second; null when it is too short to cut (a saturated second is reconciled, not split). */
export function splitChangeWindow(
  window: ChangeWindow,
): [ChangeWindow, ChangeWindow] | null {
  const span = window.to.getTime() - window.from.getTime()
  if (span < 2 * SECOND_MS) {
    return null
  }
  const middle = new Date(window.from.getTime() + floorToSecond(span / 2))
  return [
    { from: window.from, to: middle },
    { from: middle, to: window.to },
  ]
}

const formatter = (timeZone: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })

/** Offset of the zone from UTC at `instant`, in ms (local wall clock minus UTC). Throws `RangeError` for an unknown zone. */
export function getZoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  )
  const wallClockAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  )
  return wallClockAsUtc - floorToSecond(instant.getTime())
}

const toLocalText = (wallClockMs: number): string =>
  new Date(wallClockMs).toISOString().slice(0, 19).replace("T", " ")

/**
 * The account-local filter strings for a window. Across a daylight-saving
 * change the wall clock repeats or skips an hour, so the two ends can map to
 * overlapping or inverted local times: then the filter is the whole local
 * envelope of both ends, a few hours wider on each side. It can only ask for
 * more (a re-read is idempotent), never less. Null: the zone is unknown, the
 * window cannot be asked.
 */
export function toLocalChangeWindow(
  window: ChangeWindow,
  timeZone: string,
): { from: string; to: string } | null {
  try {
    const fromOffset = getZoneOffsetMs(window.from, timeZone)
    const toOffset = getZoneOffsetMs(window.to, timeZone)
    const localFrom = window.from.getTime() + fromOffset
    const localTo = window.to.getTime() + toOffset
    if (fromOffset === toOffset) {
      return { from: toLocalText(localFrom), to: toLocalText(localTo) }
    }
    return {
      from: toLocalText(
        Math.min(localFrom, localTo) - MAX_LOCAL_OFFSET_SHIFT_MS,
      ),
      to: toLocalText(Math.max(localFrom, localTo) + MAX_LOCAL_OFFSET_SHIFT_MS),
    }
  } catch (err) {
    if (err instanceof RangeError) {
      return null
    }
    throw err
  }
}

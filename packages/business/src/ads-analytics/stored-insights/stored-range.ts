import { clampCoverageToRetention } from "@chatbotx.io/database/repositories"
import {
  isValidTimeZone,
  localDateOf,
  localDayStartUtc,
  shiftLocalDate,
  subtractUtcMonths,
} from "../../ads-sync/insights/time"

const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

/** The oldest daily number kept: 25 calendar months, what the retention policy of the table drops to. */
export const STORED_DAILY_RETENTION_MONTHS = 25

/** Days the networks may still correct a number (the longest correction window of the three: Meta 28, Google 30, TikTok 28). */
export const OPEN_DAYS = 30

/** The days every routine pass re-reads (today and the two before): how fresh they are is the newest chunk's read time. */
const RECENT_DAYS = 3

/** The older open days are re-read once a day by the correction pass: late when it did not complete for two days. */
const CORRECTION_DELAYED_AFTER_MS = 48 * HOUR_MS
/** A stored read is shown as delayed after six hours when the account has no daily insights schedule yet (waiting for budget). */
const DELAYED_WITHOUT_SCHEDULE_MS = 6 * HOUR_MS
/** A stored read is never delayed sooner than this, however short the schedule. */
const MIN_DELAYED_AFTER_MS = HOUR_MS

export type StoredReadState = {
  /** The account's own time zone (null: not read yet). */
  accountTimezone: string | null
  /** Only an active, not removed account is read from the store. */
  isActive: boolean
  coverage: {
    coveredFromAt: Date
    coveredToAt: Date
    /** The zone the stored days were cut in. */
    accountTimezone: string
    /** When the read that produced the newest stored chunk began (the recent days are as fresh as this). */
    dataAsOf: Date
    /** When the whole correction window was last re-read (the older open days are as fresh as this); null: not yet. */
    lastCorrectionAt: Date | null
  } | null
  /** Minutes between the account's daily insights passes (null: waiting for budget). */
  cadenceMinutes: number | null
}

export type StoredRangeDecision =
  | {
      usable: true
      /** The days of the range as UTC instants, `[fromAt, toAt)`, in the stored zone. */
      fromAt: Date
      toAt: Date
      /** The zone the days were cut in. */
      timezone: string
      /** When the days of the range were last read: the oldest of the reads that last touched them; null when every day is final (older than any correction), which has no read time to claim. */
      dataAsOf: Date | null
      /** A day of the range the network may still correct was last read longer ago than its pass schedule allows. */
      isDelayed: boolean
    }
  | {
      usable: false
      reason:
        | "accountInactive"
        | "noCoverage"
        | "timezoneChanged"
        | "rangeNotCovered"
    }

/**
 * Whether an account's stored daily rows may answer a report over `range`
 * (account-local days, both included): the account is active, the manifest
 * exists for the current metric set, was cut in the account's zone, and after
 * the live retention cut holds every day of the range. Anything else keeps the
 * live read, whole: an account is never half stored, half live.
 */
export function decideStoredRange(input: {
  state: StoredReadState
  range: { from: string; to: string }
  now: Date
}): StoredRangeDecision {
  const { state, range, now } = input
  const { coverage } = state
  if (!state.isActive) {
    return { usable: false, reason: "accountInactive" }
  }
  if (!coverage) {
    return { usable: false, reason: "noCoverage" }
  }
  if (
    !isValidTimeZone(coverage.accountTimezone) ||
    (state.accountTimezone !== null &&
      state.accountTimezone !== coverage.accountTimezone)
  ) {
    return { usable: false, reason: "timezoneChanged" }
  }
  const timezone = coverage.accountTimezone
  const covered = clampCoverageToRetention(
    { from: coverage.coveredFromAt, to: coverage.coveredToAt },
    subtractUtcMonths(now, STORED_DAILY_RETENTION_MONTHS),
  )
  const fromAt = localDayStartUtc(range.from, timezone)
  const toAt = localDayStartUtc(shiftLocalDate(range.to, 1), timezone)
  if (!covered || fromAt < covered.from || toAt > covered.to) {
    return { usable: false, reason: "rangeNotCovered" }
  }
  return {
    usable: true,
    fromAt,
    toAt,
    timezone,
    ...storedFreshnessOf({
      range,
      timezone,
      coverage,
      cadenceMinutes: state.cadenceMinutes,
      now,
    }),
  }
}

/**
 * How fresh the days of `range` are. The newest chunk's read time only speaks
 * for the days every routine pass re-reads (the last three). The older days the
 * networks may still correct are as fresh as the last completed correction
 * pass. Days past the correction window are final only if a correction ran
 * after they had left it (a sync that stopped earlier left them as first
 * read); final days have no read time to claim. A correction that never
 * completed is unknown freshness: no time, and late. Otherwise the answer is
 * the oldest read that applies, late when it is older than that pass's
 * schedule allows (two passes, at least an hour; six hours with no schedule
 * yet; two days for the correction pass).
 */
export function storedFreshnessOf(input: {
  range: { from: string; to: string }
  timezone: string
  coverage: { dataAsOf: Date; lastCorrectionAt: Date | null }
  cadenceMinutes: number | null
  now: Date
}): { dataAsOf: Date | null; isDelayed: boolean } {
  const { range, timezone, coverage, cadenceMinutes, now } = input
  const { lastCorrectionAt } = coverage
  const today = localDateOf(now, timezone)
  const recentFrom = shiftLocalDate(today, -(RECENT_DAYS - 1))
  const openFrom = shiftLocalDate(today, -OPEN_DAYS)
  const lastClosedDay = shiftLocalDate(openFrom, -1)
  const closedTo = range.to < lastClosedDay ? range.to : lastClosedDay
  const reads: Date[] = []
  let isDelayed = false
  let isUnknown = false
  if (range.to >= recentFrom) {
    reads.push(coverage.dataAsOf)
    const recentDelayedAfterMs =
      cadenceMinutes === null
        ? DELAYED_WITHOUT_SCHEDULE_MS
        : Math.max(MIN_DELAYED_AFTER_MS, 2 * cadenceMinutes * MINUTE_MS)
    isDelayed ||=
      now.getTime() - coverage.dataAsOf.getTime() > recentDelayedAfterMs
  }
  if (range.to >= openFrom && range.from < recentFrom) {
    if (lastCorrectionAt) {
      reads.push(lastCorrectionAt)
      isDelayed ||=
        now.getTime() - lastCorrectionAt.getTime() > CORRECTION_DELAYED_AFTER_MS
    } else {
      isUnknown = true
    }
  }
  const hasClosedDays = range.from <= closedTo
  if (hasClosedDays) {
    const isFinal =
      lastCorrectionAt !== null &&
      localDateOf(lastCorrectionAt, timezone) >=
        shiftLocalDate(closedTo, OPEN_DAYS - 1)
    if (!isFinal) {
      isDelayed = true
      if (lastCorrectionAt) {
        reads.push(lastCorrectionAt)
      } else {
        isUnknown = true
      }
    }
  }
  const oldest = reads.sort((a, b) => a.getTime() - b.getTime())[0]
  return {
    dataAsOf: isUnknown ? null : (oldest ?? null),
    isDelayed: isDelayed || isUnknown,
  }
}

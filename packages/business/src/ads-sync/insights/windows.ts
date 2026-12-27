import type { AdvertisingInsightGrain } from "@chatbotx.io/database/partials"
import type { BulkJobClass } from "../cost-model"
import { diffLocalDates, shiftLocalDate } from "./time"
import type { InsightWindow } from "./types"

/** Days of daily rows a first read loads, and the longest gap a catch-up bridges; a longer gap restarts the claim. */
export const INITIAL_DAILY_DAYS = 30
/** Days of daily rows a routine pass re-reads. */
export const RECENT_DAILY_DAYS = 3
/** Hourly rows: a first read loads two days (yesterday and today); a catch-up bridges up to a week. */
export const INITIAL_HOURLY_DAYS = 2
export const HOURLY_CATCHUP_DAYS = 7
/** Overlap with the stored claim when a window is widened to reach it: the newest days are still moving; an hourly pass already re-reads yesterday. */
const DAILY_BRIDGE_OVERLAP_DAYS = 2
const HOURLY_BRIDGE_OVERLAP_DAYS = 0
const CORRECTION_INTERVAL_MS = 24 * 60 * 60 * 1000

/** What the stored claim says, in account-local days (`toDate` is the last day the claim reaches into). */
export type CoverageDays = {
  fromDate: string
  toDate: string
  lastCorrectionAt: Date | null
  /** A correction pass in progress has re-read the days from here up to today; the older ones are still owed. */
  correctionCursorDate: string | null
}

export type InsightChunk = {
  window: InsightWindow
  jobClass: BulkJobClass
  /** Which end of the window the chunks run from: a read cut in halves keeps this order. */
  direction: "newestFirst" | "oldestFirst"
  /** Set on a chunk of the correction pass: once it commits, the days from its first day to today are corrected. */
  correctionCursorDate: string | null
  /** The pass committed this chunk last of a read of the whole correction window. */
  completesCorrection: boolean
}

export type InsightPassPlan = { chunks: InsightChunk[] }

/** Splits `[from, to]` into windows of at most `maxDays` days, oldest first; the newest window is the full one (the freshest days come in one read). */
function splitWindow(window: InsightWindow, maxDays: number): InsightWindow[] {
  const windows: InsightWindow[] = []
  let to = window.to
  while (to >= window.from) {
    const from = shiftLocalDate(to, -(maxDays - 1))
    windows.unshift({ from: from > window.from ? from : window.from, to })
    to = shiftLocalDate(from, -1)
  }
  return windows
}

const reversed = <T>(items: readonly T[]): T[] => [...items].reverse()

/** The correction chunks of `[from, to]`: newest first, each one moving the cursor, the last one completing the correction. */
function correctionChunks(
  window: InsightWindow,
  maxDaysPerRead: number,
): InsightChunk[] {
  const windows = reversed(splitWindow(window, maxDaysPerRead))
  return windows.map((chunkWindow, index) => ({
    window: chunkWindow,
    jobClass: "correction",
    direction: "newestFirst",
    correctionCursorDate: chunkWindow.from,
    completesCorrection: index === windows.length - 1,
  }))
}

/**
 * What one run reads, as ordered chunks of at most `maxDaysPerRead` days, each
 * committed on its own so a refused or failed request keeps the progress made.
 *
 * Daily numbers: no claim yet (or one the catch-up cannot reach) loads the last
 * 30 days, newest first. Otherwise the run first re-reads the last 3 days
 * (widened down to the claim when it was away), and once a day the rest of the
 * network's correction window, newest first, with a cursor kept on the claim:
 * a run that was refused midway resumes below the cursor instead of reading the
 * newest days again. Whatever of the first 30 days the claim does not reach
 * yet is read after that. Chunks that join the claim go oldest first, so the
 * claim only ever grows from one end.
 *
 * Hourly numbers: yesterday and today every run (yesterday's last hours settle
 * through the day), bridging an absence of up to a week.
 */
export function planInsightPass(input: {
  grain: AdvertisingInsightGrain
  today: string
  now: Date
  coverage: CoverageDays | null
  correctionWindowDays: number
  maxDaysPerRead: number
}): InsightPassPlan {
  const { grain, today, coverage, maxDaysPerRead } = input
  const isDaily = grain === "daily"
  const catchupDays = isDaily ? INITIAL_DAILY_DAYS : HOURLY_CATCHUP_DAYS
  const initialDays = isDaily ? INITIAL_DAILY_DAYS : INITIAL_HOURLY_DAYS
  const initialFrom = shiftLocalDate(today, -(initialDays - 1))
  const isReachable =
    coverage !== null && diffLocalDates(coverage.toDate, today) <= catchupDays
  if (!(isReachable && coverage)) {
    // Nothing claimed, or a gap longer than the catch-up: load the first window, newest first.
    const loadWindow = { from: initialFrom, to: today }
    if (isDaily && initialDays >= input.correctionWindowDays) {
      return {
        chunks: correctionChunks(loadWindow, maxDaysPerRead).map((chunk) => ({
          ...chunk,
          jobClass: "insights",
        })),
      }
    }
    return {
      chunks: reversed(splitWindow(loadWindow, maxDaysPerRead)).map(
        (window) => ({
          window,
          jobClass: "insights",
          direction: "newestFirst",
          correctionCursorDate: null,
          completesCorrection: false,
        }),
      ),
    }
  }
  const recentFrom = shiftLocalDate(
    today,
    -((isDaily ? RECENT_DAILY_DAYS : INITIAL_HOURLY_DAYS) - 1),
  )
  const bridgeFrom = shiftLocalDate(
    coverage.toDate,
    -(isDaily ? DAILY_BRIDGE_OVERLAP_DAYS : HOURLY_BRIDGE_OVERLAP_DAYS),
  )
  const mainFrom = bridgeFrom < recentFrom ? bridgeFrom : recentFrom
  const isCorrection =
    isDaily &&
    (coverage.lastCorrectionAt === null ||
      input.now.getTime() - coverage.lastCorrectionAt.getTime() >=
        CORRECTION_INTERVAL_MS)
  const isFirstWindowIncomplete = isDaily && coverage.fromDate > initialFrom
  const correctionFloor = shiftLocalDate(
    today,
    -(
      (isFirstWindowIncomplete
        ? Math.max(input.correctionWindowDays, initialDays)
        : input.correctionWindowDays) - 1
    ),
  )
  const remainderTo = shiftLocalDate(
    coverage.correctionCursorDate && coverage.correctionCursorDate < mainFrom
      ? coverage.correctionCursorDate
      : mainFrom,
    -1,
  )
  const hasRemainder = isCorrection && remainderTo >= correctionFloor
  const mainWindows = splitWindow({ from: mainFrom, to: today }, maxDaysPerRead)
  const chunks: InsightChunk[] = mainWindows.map((window, index) => ({
    window,
    jobClass: "insights",
    direction: "oldestFirst",
    correctionCursorDate: null,
    completesCorrection:
      isCorrection && !hasRemainder && index === mainWindows.length - 1,
  }))
  if (hasRemainder) {
    chunks.push(
      ...correctionChunks(
        { from: correctionFloor, to: remainderTo },
        maxDaysPerRead,
      ),
    )
  } else if (isFirstWindowIncomplete && !isCorrection) {
    // The first window's older days an earlier run did not finish.
    for (const window of reversed(
      splitWindow(
        { from: initialFrom, to: shiftLocalDate(coverage.fromDate, -1) },
        maxDaysPerRead,
      ),
    )) {
      chunks.push({
        window,
        jobClass: "insights",
        direction: "newestFirst",
        correctionCursorDate: null,
        completesCorrection: false,
      })
    }
  }
  return { chunks }
}

/** A window cut in two halves (the older first), for a read the network found too large; null when it is one day. */
export function halveWindow(
  window: InsightWindow,
): [InsightWindow, InsightWindow] | null {
  const days = diffLocalDates(window.from, window.to) + 1
  if (days <= 1) {
    return null
  }
  const firstHalfDays = Math.floor(days / 2)
  const firstTo = shiftLocalDate(window.from, firstHalfDays - 1)
  return [
    { from: window.from, to: firstTo },
    { from: shiftLocalDate(firstTo, 1), to: window.to },
  ]
}

import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  CONVERSION_RAW_RETENTION_MONTHS,
  rawHistoryStart,
} from "@chatbotx.io/database/partials"
import { conversionStatRepository } from "@chatbotx.io/database/repositories"
import { DATE_FORMAT, formatWithFallback } from "@chatbotx.io/utils/datetime"
import { fromZonedTime } from "date-fns-tz"
import { ConversionsRequestError } from "./errors"

/** One day in milliseconds: the one declaration the conversion modules share. */
export const MS_PER_DAY = 24 * 60 * 60 * 1000

/** The UTC calendar day of an instant, `YYYY-MM-DD`. */
const toDateKey = (date: Date): string => date.toISOString().slice(0, 10)

/**
 * The workspace-local calendar day of an instant, `YYYY-MM-DD`. Computed in
 * code (an unusable zone degrades to UTC) so the hot path never asks Postgres
 * to resolve a zone name; the rollup recomputes the same day with the zone
 * resolved in SQL.
 */
export const localDateOf = (occurredAt: Date, timezone: string): string =>
  formatWithFallback(occurredAt, timezone, DATE_FORMAT)

/** Local midnight of `date` (`YYYY-MM-DD`) in `timezone`, as the exact UTC instant. */
export const localDayStart = (date: string, timezone: string): Date =>
  fromZonedTime(`${date}T00:00:00.000`, timezone)

/** The last local millisecond of `date` in `timezone`. */
export const localDayEnd = (date: string, timezone: string): Date =>
  fromZonedTime(`${date}T23:59:59.999`, timezone)

/** Time between clamping a range to the raw history and checking it here: the start moves on with the clock. */
const CLAMPED_RANGE_GRACE_MS = 60_000

/**
 * Raw history keeps 13 months: a range that starts earlier would silently lose
 * its oldest part, so it is rejected (`rangeTooOld`, 400) instead. With a
 * `timezone` the comparison is by workspace-local day (the Overview's day
 * granularity: the day the history begins on is still allowed); without it, by
 * exact instant, with a minute of grace so a range just moved up to the start
 * (`clampToRawHistory`) always passes.
 */
export function assertWithinRawHistory(
  since: Date,
  now: Date = new Date(),
  timezone?: string,
): void {
  const start = rawHistoryStart(now)
  const isTooOld = timezone
    ? localDateOf(since, timezone) < localDateOf(start, timezone)
    : since.getTime() < start.getTime() - CLAMPED_RANGE_GRACE_MS
  if (isTooOld) {
    throw new ConversionsRequestError("rangeTooOld")
  }
}

/** The calendar day `days` away from `date` (`YYYY-MM-DD` arithmetic, no time zone involved). */
export const shiftLocalDate = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + days * MS_PER_DAY)
    .toISOString()
    .slice(0, 10)

/** Every local day from `from` to `to`, inclusive. */
export function enumerateLocalDates(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date <= to; date = shiftLocalDate(date, 1)) {
    dates.push(date)
  }
  return dates
}

/** Daily and monthly `ConversionDailyStat` rows are kept this many years. */
const CONVERSION_STAT_RETENTION_YEARS = 10

/**
 * Day stat rows before this local date (`YYYY-MM-DD`, the first of a month) are
 * folded into monthly rows; days from it on keep day rows and, for at least the
 * raw retention, their raw events. Whole months only, so a folded month never
 * overlaps a day that can still be recomputed.
 */
export const foldBeforeDate = (now: Date): string =>
  toDateKey(
    new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth() - CONVERSION_RAW_RETENTION_MONTHS,
        1,
      ),
    ),
  )

/** Stat rows before this local date are past the 10-year retention and deleted. */
export const statRetentionCutoffDate = (now: Date): string =>
  toDateKey(
    new Date(
      Date.UTC(
        now.getUTCFullYear() - CONVERSION_STAT_RETENTION_YEARS,
        now.getUTCMonth(),
        now.getUTCDate(),
      ),
    ),
  )

/**
 * The first workspace-local day (`YYYY-MM-DD`) whose raw events are all inside the
 * raw history, whatever the zone: a local day starts at most 14 hours before its
 * UTC date, so the day two UTC dates after the history's start is the first that
 * cannot begin before it. A day before this one may have lost events to retention,
 * so recomputing it would replace its valid aggregates with partial ones.
 */
export const firstFullRawHistoryDate = (now: Date): string =>
  shiftLocalDate(toDateKey(rawHistoryStart(now)), 2)

/**
 * Marks every workspace-local day that still has raw history dirty, so the stat
 * rollup recomputes it. A change of the workspace time zone moves events between
 * local days (an event at 23:30 UTC changes day when the zone moves east), and the
 * daily rows are stored by local day, so every day the raw history covers is
 * stale. The range starts at the first day that is entirely inside the raw history
 * (older days keep their stored aggregates: their raw events may be gone) and is
 * padded by a day at the end: the local date of an instant differs from its UTC
 * date by up to a day, whichever way the zone moves. Must run
 * in the transaction that writes the new time zone, so no write can leave the
 * zone changed with the days unmarked.
 */
export async function markRawHistoryDaysDirty(
  input: { workspaceId: string; now?: Date },
  tx: DatabaseClient,
): Promise<void> {
  const now = input.now ?? new Date()
  await conversionStatRepository.markRangeDirty(
    {
      workspaceId: input.workspaceId,
      from: firstFullRawHistoryDate(now),
      to: toDateKey(new Date(now.getTime() + MS_PER_DAY)),
    },
    tx,
  )
}

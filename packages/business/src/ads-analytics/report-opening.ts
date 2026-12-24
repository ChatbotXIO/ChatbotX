import { ConversionsRequestError } from "../conversions/errors"
import { logger } from "../logger"
import type {
  AdPerformanceReportFailure,
  ParsedReportRangeInput,
} from "./ad-performance-report-schema"
import { MAX_ADS_ANALYTICS_RANGE_DAYS, rangeDays } from "./date-range"
import {
  type ReportAccountScope,
  resolveReportAccountScope,
} from "./report-account-scope"
import {
  type ReportInboxScope,
  resolveReportInboxScope,
} from "./report-inbox-scope"
import {
  type ReportingSources,
  resolveReportingSources,
} from "./reporting-sources"

/** What every report of an ad account is opened with: the inbox selection, the sources and what the report is over. */
export type ReportOpening = {
  /** Set when the request had `inboxIds`: conversations, rows and totals are narrowed to these inboxes. */
  inboxScope?: ReportInboxScope
  sources: ReportingSources
  /** One ad account, or every account of one currency. */
  accountScope: ReportAccountScope
}

/** UTC-12 (Baker Island) is the smallest offset a timezone can have (UTC+14 the largest). */
const MIN_UTC_OFFSET_MS = -12 * 60 * 60 * 1000

/** Meta Insights only answers for the last 37 months. */
const META_INSIGHTS_MAX_MONTHS = 37

/**
 * The first calendar day (`YYYY-MM-DD`, UTC) Meta Insights still answers for:
 * today minus 37 calendar months, the day clamped to the target month's length.
 */
export function metaInsightsEarliestDay(now: Date = new Date()): string {
  const start = new Date(now)
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - META_INSIGHTS_MAX_MONTHS)
  const lastDay = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  ).getUTCDate()
  start.setUTCDate(Math.min(now.getUTCDate(), lastDay))
  return start.toISOString().slice(0, 10)
}

/**
 * The checks every report of an ad account makes before resolving what it is
 * over: the range bounds (`ConversionsRequestError` when it predates what Meta
 * keeps), the inbox selection and whether the workspace has any reporting
 * source.
 */
export async function openReportSources(
  input: ParsedReportRangeInput,
): Promise<
  { failure: AdPerformanceReportFailure } | Omit<ReportOpening, "accountScope">
> {
  // Before anything else: a bad selection is the caller's input (400), never an "all inboxes" report.
  const inboxScope = input.inboxIds
    ? await resolveReportInboxScope({
        workspaceId: input.workspaceId,
        inboxIds: input.inboxIds,
        conversationChannel: input.conversationChannel,
      })
    : undefined
  if (rangeDays(input.from, input.to) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { failure: { state: "tooLarge", reason: "rangeTooLong" } }
  }
  // The account's timezone is unknown yet, so its "today" is somewhere between
  // UTC-12 and UTC+14: reject only a start older than the limit of the zone
  // furthest behind, never a day that is valid for the account's own zone.
  if (
    input.from <
    metaInsightsEarliestDay(new Date(Date.now() + MIN_UTC_OFFSET_MS))
  ) {
    throw new ConversionsRequestError(
      "rangeTooOld",
      `The date range starts more than ${META_INSIGHTS_MAX_MONTHS} months ago. Meta keeps ad insights for ${META_INSIGHTS_MAX_MONTHS} months: use a later start date.`,
    )
  }
  const sources = await resolveReportingSources(input.workspaceId)
  if (sources.sources.length === 0) {
    return { failure: { state: "notConnected" } }
  }
  return { inboxScope, sources }
}

/** `openReportSources`, then what the report is over. */
export async function openReport(
  input: ParsedReportRangeInput,
): Promise<{ failure: AdPerformanceReportFailure } | ReportOpening> {
  const opened = await openReportSources(input)
  if ("failure" in opened) {
    return opened
  }
  const resolved = await resolveReportAccountScope(input, opened.sources)
  if ("failure" in resolved) {
    return resolved
  }
  return { ...opened, accountScope: resolved.scope }
}

/**
 * Runs one report: a range Meta no longer answers for is the caller's input
 * (`ConversionsRequestError`, an API 4xx); anything else unexpected (Redis, the
 * database) is an `unavailable` result, never a thrown 500.
 */
export async function guardReport<Report>(
  workspaceId: string,
  run: () => Promise<Report>,
): Promise<Report | AdPerformanceReportFailure> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof ConversionsRequestError) {
      throw err
    }
    logger.error({ err, workspaceId }, "Ads performance report failed")
    return { state: "unavailable", reason: "providerUnavailable" }
  }
}

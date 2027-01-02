import type {
  AdPerformanceReport,
  ReadyAdPerformanceReport,
  ReportingSourceSummary,
  TooLargeReason,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { ORPCError } from "@orpc/client"
import type { UseQueryResult } from "@tanstack/react-query"

/** Why a report shows a message instead of numbers. */
export type AdsReportBlock =
  | "notConnected"
  | "reconnectRequired"
  | "adAccountNotFound"
  | "tooLarge"
  | "unavailable"
  | "failed"
  | "rangeTooOld"
  | "noAds"
  | "noInboxMatch"
  | "inboxesUnavailable"

/** Why a report is unavailable or too large, when the copy depends on it. */
export type AdsReportBlockReason =
  | Extract<AdPerformanceReport, { state: "unavailable" }>["reason"]
  | TooLargeReason

/** Meta's usual wait before an account throttle lifts, shown when the report carries none. */
const DEFAULT_THROTTLE_MINUTES = 5
const SECONDS_PER_MINUTE = 60

export const minutesOf = (retryAfterSeconds: number | undefined): number =>
  retryAfterSeconds === undefined
    ? DEFAULT_THROTTLE_MINUTES
    : Math.max(1, Math.ceil(retryAfterSeconds / SECONDS_PER_MINUTE))

/** What Retry refetches and whether that is running (the query result fits). */
export type RetryQuery = { isFetching: boolean; refetch: () => unknown }

/** The conversions API error code for a range that starts before the stored history (a private CAPI query answers it). */
const RANGE_TOO_OLD_CODE = "rangeTooOld"

/** A `rangeTooOld` answer never changes on a retry: only a later start date helps. */
export const isRangeTooOldError = (error: unknown): boolean =>
  error instanceof ORPCError && error.code === RANGE_TOO_OLD_CODE

/** `reportTimeoutException` in `@chatbotx.io/business`: a report that hit its limit would hit it again. */
const REPORT_TIMEOUT_CODE = "reportTimeout"

export const isReportTimeout = (error: unknown): boolean =>
  error instanceof ORPCError && error.code === REPORT_TIMEOUT_CODE

const MAX_QUERY_RETRIES = 3

/** The `retry` of the report queries: `rangeTooOld` and a timeout show their message at once instead of after three pointless retries. */
export const retryReportQuery = (
  failureCount: number,
  error: unknown,
): boolean =>
  !(isRangeTooOldError(error) || isReportTimeout(error)) &&
  failureCount < MAX_QUERY_RETRIES

/** The block a failed query shows: its own copy for `rangeTooOld`, else the generic one. */
const failedBlockOf = (error: unknown): AdsReportBlock =>
  isRangeTooOldError(error) ? "rangeTooOld" : "failed"

export type BlockedReportOutcome = {
  kind: "blocked"
  block: AdsReportBlock
  reason?: AdsReportBlockReason
  retryAfterSeconds?: number
  /** The query Retry refetches (the report query stays disabled while the accounts are unusable). */
  retry: RetryQuery
  /** Set for `noAds` / `noInboxMatch`: the report is fine, its warnings and filters still show. */
  report?: ReadyAdPerformanceReport
}

type ReportOutcome =
  | { kind: "loading" }
  | BlockedReportOutcome
  | { kind: "ready"; report: ReadyAdPerformanceReport }

/** The report behind an outcome, when there is one (ready, or blocked as empty). */
export function reportOf(
  outcome: ReportOutcome,
): ReadyAdPerformanceReport | null {
  if (outcome.kind === "loading") {
    return null
  }
  return outcome.report ?? null
}

/** What the ad accounts alone already say: nothing to read, or nothing usable. Null while they can still be read. */
export function blockOfAccounts(
  accounts: ReportingAdAccounts,
): AdsReportBlock | null {
  if (accounts.data.length > 0) {
    return null
  }
  if (accounts.sources.length === 0) {
    return "notConnected"
  }
  if (
    accounts.sources.every((source) => source.health === "reconnectRequired")
  ) {
    return "reconnectRequired"
  }
  return accounts.complete ? "adAccountNotFound" : "failed"
}

/**
 * An account with no ads at all. Deleted ads drop out of `totalCount` (default
 * status set) but keep their spend in the account totals, so both must be empty.
 */
export function hasNoAds(report: ReadyAdPerformanceReport): boolean {
  return report.totalCount === 0 && report.totals.spend === 0
}

/** Blocks whose conversation counts must stay hidden: the history is gone, the report was fine, or no inbox is usable. */
const NO_CONVERSATIONS_FALLBACK: readonly AdsReportBlock[] = [
  "rangeTooOld",
  "noInboxMatch",
  "inboxesUnavailable",
]

/** Facebook data is missing, but the conversations our own data holds can still be shown for the selected inboxes. */
export const hasConversationsFallback = (
  outcome: ReportOutcome,
  inboxSelectionEmpty: boolean,
): boolean =>
  outcome.kind === "blocked" &&
  !inboxSelectionEmpty &&
  !NO_CONVERSATIONS_FALLBACK.includes(outcome.block)

/** The Retarget dialog and its sync read the ad accounts of the workspace-wide Meta connection only, never a channel's own. */
const hasWorkspaceConnection = (
  sources: readonly ReportingSourceSummary[] | undefined,
): boolean =>
  sources?.some(
    (source) => source.kind === "workspace" && source.health === "connected",
  ) ?? false

/** Retarget needs the workspace-wide Meta connection (and, without a report, an ad account on it), not a ready report. */
export function canOfferRetarget(
  outcome: ReportOutcome,
  accounts: ReportingAdAccounts | undefined,
  inboxSelectionEmpty: boolean,
): boolean {
  const report = reportOf(outcome)
  if (report) {
    return hasWorkspaceConnection(report.sources)
  }
  return (
    hasConversationsFallback(outcome, inboxSelectionEmpty) &&
    (accounts?.data.length ?? 0) > 0 &&
    hasWorkspaceConnection(accounts?.sources)
  )
}

/** The block, and what its copy depends on, of a report that is not ready (the daily chart's reports have the same shape). */
export function blockOfFailedReport(
  report: Exclude<AdPerformanceReport, { state: "ready" }>,
): Pick<BlockedReportOutcome, "block" | "reason" | "retryAfterSeconds"> {
  return {
    block: report.state,
    reason:
      report.state === "unavailable" || report.state === "tooLarge"
        ? report.reason
        : undefined,
    retryAfterSeconds:
      report.state === "unavailable" ? report.retryAfterSeconds : undefined,
  }
}

/** The outcome of the accounts list: a message, still loading, or null once it has nothing to say. */
function resolveAccounts(
  accounts: UseQueryResult<ReportingAdAccounts, unknown>,
): ReportOutcome | null {
  if (accounts.isLoadingError) {
    return {
      kind: "blocked",
      block: failedBlockOf(accounts.error),
      retry: accounts,
    }
  }
  if (!accounts.data) {
    return { kind: "loading" }
  }
  const block = blockOfAccounts(accounts.data)
  return block ? { kind: "blocked", block, retry: accounts } : null
}

/** The outcome of the report query alone, once the accounts have nothing to say. */
function resolveReportQuery(
  report: UseQueryResult<AdPerformanceReport, unknown>,
  inboxSelectionEmpty: boolean,
  emptyBlockOf: (report: ReadyAdPerformanceReport) => AdsReportBlock | null,
): ReportOutcome {
  if (inboxSelectionEmpty) {
    return { kind: "blocked", block: "inboxesUnavailable", retry: report }
  }
  if (report.isLoadingError) {
    return {
      kind: "blocked",
      block: failedBlockOf(report.error),
      retry: report,
    }
  }
  const { data } = report
  if (!data) {
    return { kind: "loading" }
  }
  if (data.state === "ready") {
    const block = emptyBlockOf(data)
    return block
      ? { kind: "blocked", block, retry: report, report: data }
      : { kind: "ready", report: data }
  }
  return { kind: "blocked", ...blockOfFailedReport(data), retry: report }
}

/**
 * Maps the accounts list and the report query onto one outcome: skeletons, one
 * message, or numbers. A failed refetch never replaces numbers already on
 * screen (`isLoadingError`, not `isError`).
 */
export function resolveReportOutcome(input: {
  accounts: UseQueryResult<ReportingAdAccounts, unknown>
  report: UseQueryResult<AdPerformanceReport, unknown>
  /** The URL's inboxes are all unusable: the report is off and a cached unfiltered one must not stand in for it. */
  inboxSelectionEmpty: boolean
  /**
   * The URL names the ad account: the server reads it directly, so the report
   * runs and answers on its own, whatever the account list says.
   */
  adAccountExplicit: boolean
  /** What a report without ads means on this view (no ads, no match for a filter), or null to show it as numbers. */
  emptyBlockOf: (report: ReadyAdPerformanceReport) => AdsReportBlock | null
}): ReportOutcome {
  const { accounts, report, inboxSelectionEmpty, adAccountExplicit } = input
  if (!adAccountExplicit) {
    const accountsOutcome = resolveAccounts(accounts)
    if (accountsOutcome) {
      return accountsOutcome
    }
  }
  return resolveReportQuery(report, inboxSelectionEmpty, input.emptyBlockOf)
}

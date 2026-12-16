import type {
  AdPerformanceRow,
  AdReportSortKey,
  AdStatus,
  ParsedAdPerformanceReportInput,
} from "./ad-performance-report-schema"

/** Meta `effective_status` → the report's status; anything unlisted is `unknown`. */
const STATUS_BY_EFFECTIVE_STATUS: Readonly<Record<string, AdStatus>> = {
  ACTIVE: "active",
  PAUSED: "paused",
  CAMPAIGN_PAUSED: "paused",
  ADSET_PAUSED: "paused",
  PENDING_REVIEW: "inReview",
  IN_PROCESS: "inReview",
  PREAPPROVED: "inReview",
  DISAPPROVED: "rejected",
  WITH_ISSUES: "withIssues",
  PENDING_BILLING_INFO: "withIssues",
  ARCHIVED: "archived",
  DELETED: "deleted",
}

export const statusOfEffectiveStatus = (
  effectiveStatus: string | undefined,
): AdPerformanceRow["status"] =>
  (effectiveStatus && STATUS_BY_EFFECTIVE_STATUS[effectiveStatus]) || "unknown"

const hasActivity = (row: AdPerformanceRow): boolean =>
  row.hadDelivery || row.conversations > 0

/** Default: everything not deleted or archived, plus archived ads that had delivery. */
const isInDefaultStatusSet = (row: AdPerformanceRow): boolean =>
  row.status === "deleted"
    ? false
    : row.status !== "archived" || hasActivity(row)

const matchesSearch = (row: AdPerformanceRow, needle: string): boolean =>
  [
    row.adId,
    row.adName,
    row.campaignId,
    row.campaignName,
    row.adSetId,
    row.adSetName,
  ].some((value) => value?.toLowerCase().includes(needle))

type SortValue = number | string | null

const sortValueOf = (row: AdPerformanceRow, key: AdReportSortKey): SortValue =>
  key === "name" ? (row.adName?.toLowerCase() ?? null) : row[key]

const compareValues = (a: number | string, b: number | string): number => {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/** Nulls last in either direction, ties broken by ad id so paging is stable. */
function compareRows(
  a: AdPerformanceRow,
  b: AdPerformanceRow,
  key: AdReportSortKey,
  direction: "asc" | "desc",
): number {
  const left = sortValueOf(a, key)
  const right = sortValueOf(b, key)
  if (left === null || right === null) {
    if (left !== right) {
      return left === null ? 1 : -1
    }
  } else if (left !== right) {
    const order = compareValues(left, right)
    return direction === "asc" ? order : -order
  }
  return compareValues(a.adId, b.adId)
}

type ReportPage = {
  rows: AdPerformanceRow[]
  totalCount: number
  pageCount: number
}

/** Filter, then sort, then page: the table's controls never reach the snapshot's totals. */
export function queryRows(
  rows: readonly AdPerformanceRow[],
  input: ParsedAdPerformanceReportInput,
): ReportPage {
  const needle = input.search?.toLowerCase()
  const statuses = input.statuses?.length ? new Set(input.statuses) : null
  const matching = rows
    .filter((row) =>
      statuses
        ? row.status !== "unknown" && statuses.has(row.status)
        : isInDefaultStatusSet(row),
    )
    .filter((row) => !input.withConversationsOnly || row.conversations > 0)
    .filter((row) => !needle || matchesSearch(row, needle))
    .sort((a, b) => compareRows(a, b, input.sortBy, input.sortDirection))
  const start = (input.page - 1) * input.perPage
  return {
    rows: matching.slice(start, start + input.perPage),
    totalCount: matching.length,
    pageCount: Math.ceil(matching.length / input.perPage),
  }
}

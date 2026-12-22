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

/** Nulls last in either direction, ties broken by the row's id so paging is stable. */
export function compareBySortValue<Row>(
  a: Row,
  b: Row,
  sortValue: (row: Row) => SortValue,
  direction: "asc" | "desc",
  idOf: (row: Row) => string,
): number {
  const left = sortValue(a)
  const right = sortValue(b)
  if (left === null || right === null) {
    if (left !== right) {
      return left === null ? 1 : -1
    }
  } else if (left !== right) {
    const order = compareValues(left, right)
    return direction === "asc" ? order : -order
  }
  return compareValues(idOf(a), idOf(b))
}

type ReportPage<Row> = {
  rows: Row[]
  totalCount: number
  pageCount: number
}

/** One page of already filtered and sorted rows, with the counts of the whole match. */
export function pageOf<Row>(
  matching: readonly Row[],
  input: { page: number; perPage: number },
): ReportPage<Row> {
  const start = (input.page - 1) * input.perPage
  return {
    rows: matching.slice(start, start + input.perPage),
    totalCount: matching.length,
    pageCount: Math.ceil(matching.length / input.perPage),
  }
}

/** Filter, then sort, then page: the table's controls never reach the snapshot's totals. */
export function queryRows(
  rows: readonly AdPerformanceRow[],
  input: ParsedAdPerformanceReportInput,
): ReportPage<AdPerformanceRow> {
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
    .sort((a, b) =>
      compareBySortValue(
        a,
        b,
        (row) => sortValueOf(row, input.sortBy),
        input.sortDirection,
        (row) => row.adId,
      ),
    )
  return pageOf(matching, input)
}

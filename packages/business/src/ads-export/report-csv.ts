import {
  type CsvCell,
  escapeCsvCell,
  quoteCsvField,
  UTF8_BOM,
} from "@chatbotx.io/utils/csv"
import type { AdsAttributedAdsResult } from "../ads-attribution/attributed-ads"
import {
  ATTRIBUTED_ADS_DEFAULT_SORT,
  type AttributedAdsLevel,
  type AttributedAdsRow,
} from "../ads-attribution/attributed-ads-schema"
import type {
  AdsTimeReport,
  AdsTimeReportMetrics,
} from "../ads-attribution/time-report-schema"
import {
  type ColumnValue,
  type ColumnValueContext,
  rowColumnValue,
  totalColumnValue,
} from "./column-values"
import { type AdsColumnId, columnDef } from "./columns"
import type { AdsReportExportQuery, TimeExportColumnId } from "./export-schema"
import { timeColumnValue } from "./time-columns"

/**
 * The CSV files of the Ads report tabs. Every cell is quoted. Text (names,
 * ids, notes) goes through `escapeCsvCell` (formula characters neutralized,
 * quotes doubled, line breaks flattened); our numbers and revenue amounts are
 * written as they are, so a spreadsheet keeps `-5` a number, never `'-5` text.
 * A value the report does not know is an empty cell, never 0. Amounts are
 * never added across currencies: revenue has one column per currency and the
 * network's totals one row per currency when there are several.
 */

type ReadyAttributed = Extract<AdsAttributedAdsResult, { state: "ready" }>
/** A revenue amount (a decimal string), written as a number. */
type Amount = { readonly amount: string }
type Row = readonly (CsvCell | Amount)[]
type Amounts = readonly { currency: string; amount: string }[] | null

/** The file and how many report rows it holds (totals and notes excluded). */
export type ReportCsv = { csv: string; rowCount: number }

const DECIMAL_RE = /^-?\d+(\.\d+)?$/

/** A number is never a formula: it skips the guard. A string that is not a plain decimal stays guarded. */
function csvCell(cell: CsvCell | Amount): string {
  if (typeof cell === "number") {
    return quoteCsvField(String(cell))
  }
  if (typeof cell === "object" && cell !== null) {
    return DECIMAL_RE.test(cell.amount)
      ? quoteCsvField(cell.amount)
      : escapeCsvCell(cell.amount)
  }
  return escapeCsvCell(cell)
}

const csvRow = (row: Row): string => `${row.map(csvCell).join(",")}\n`

const toFile = (sections: readonly (readonly Row[])[]): string =>
  UTF8_BOM + sections.map((rows) => rows.map(csvRow).join("")).join("\n")

/** An instant as a local ISO time with its offset in `timezone`, e.g. 2026-12-01T00:00:00+07:00. */
export function localIsoTime(instant: string, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "longOffset",
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value]),
  )
  const offset = (parts.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00"
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`
}

/** Every currency the revenue of these metrics is in, sorted. */
const revenueCurrencies = (amounts: readonly Amounts[]): string[] =>
  [
    ...new Set(
      amounts.flatMap((entries) => (entries ?? []).map((e) => e.currency)),
    ),
  ].sort()

/** The revenue cells of one row: one per currency (0 when counted and none in it), empty when not counted. */
function revenueCells(amounts: Amounts, currencies: readonly string[]): Row {
  if (currencies.length === 0) {
    return [amounts === null ? null : 0]
  }
  return currencies.map((currency) => {
    if (amounts === null) {
      return null
    }
    const entry = amounts.find((e) => e.currency === currency)
    return entry ? { amount: entry.amount } : 0
  })
}

const revenueHeaders = (currencies: readonly string[]): string[] =>
  currencies.length === 0
    ? ["revenue"]
    : currencies.map((currency) => `revenue.${currency}`)

/** A Time table metrics row's cells, in column order. */
const timeCells = (
  columns: readonly TimeExportColumnId[],
  metrics: AdsTimeReportMetrics,
  currencies: readonly string[],
): Row =>
  columns.flatMap((id) =>
    id === "revenue"
      ? revenueCells(metrics.revenueByCurrency, currencies)
      : [timeColumnValue(id, metrics)],
  )

const yesNo = (value: boolean): string => (value ? "yes" : "no")

/** The Time tab: one row per bucket, newest first as on the page, then the totals and the notes. */
export function timeReportCsv(
  report: AdsTimeReport,
  input: AdsReportExportQuery,
  dataAsOf: string,
): ReportCsv {
  const columns = input.columns as TimeExportColumnId[]
  const currencies = revenueCurrencies(
    [...report.buckets, report.totals].map((m) => m.revenueByCurrency),
  )
  const header = [
    "rowType",
    "start",
    "end",
    ...columns.flatMap((id) =>
      id === "revenue" ? revenueHeaders(currencies) : [id],
    ),
  ]
  const local = (instant: string) => localIsoTime(instant, report.timezone)
  const rows = [...report.buckets]
    .reverse()
    .map((bucket) => [
      "row",
      local(bucket.start),
      local(bucket.end),
      ...timeCells(columns, bucket, currencies),
    ])
  const total = [
    "total",
    null,
    null,
    ...timeCells(columns, report.totals, currencies),
  ]
  const { totals } = report
  const notes: Row[] = [
    ["report", "time"],
    ["bucket", input.bucket],
    ["from", local(input.from)],
    ["to", local(input.to)],
    ["timezone", report.timezone],
    ["dataAsOf", dataAsOf],
    ["provisionalSince", report.provisionalSince],
    ["phoneCountMode", report.phoneCountMode],
    ["conversationsCountedSince", totals.coverage.countedSince],
    ["conversationsComplete", yesNo(totals.coverage.complete)],
    ["ordersCountedSince", totals.orderCoverage.countedSince],
    ["ordersComplete", yesNo(totals.orderCoverage.complete)],
    ...filterNotes(input),
    [
      "emptyCell",
      "Not known (not counted yet, or not for this filter); never 0",
    ],
  ]
  return {
    csv: toFile([[header, ...rows, total], notes]),
    rowCount: rows.length,
  }
}

/** The filters of the request, the ones set only. */
function filterNotes(input: AdsReportExportQuery): Row[] {
  const filters: [string, string | boolean | undefined][] = [
    ["network", input.network],
    ["adAccountId", input.adAccountId],
    ["status", input.status],
    ["channel", input.channel],
    ["inboxIds", input.inboxIds?.join(" ")],
    ["campaignId", input.campaignId],
    ["adSetId", input.adSetId],
    ["creativeId", input.creativeId],
    ["search", input.search],
    ["withConversationsOnly", input.withConversationsOnly],
  ]
  return filters
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) =>
      typeof value === "boolean" ? [key, yesNo(value)] : [key, value],
    )
}

const IDENTITY_FIELDS = {
  campaign: ["network", "adAccountId", "campaignId", "name"],
  adSet: [
    "network",
    "adAccountId",
    "campaignId",
    "campaignName",
    "adSetId",
    "name",
  ],
  ad: [
    "network",
    "adAccountId",
    "campaignId",
    "campaignName",
    "adSetId",
    "adSetName",
    "adKey",
    "name",
  ],
} as const satisfies Record<
  AttributedAdsLevel,
  readonly (keyof AttributedAdsRow)[]
>

/** The cells of one column for a value: revenue spreads over its currencies; what is not one number is empty. */
function valueCells(
  value: ColumnValue,
  currencies: readonly string[],
  perCurrency: (
    entries: { currency: string; value: number | null }[],
  ) => CsvCell,
): Row {
  switch (value.kind) {
    case "amounts":
      return revenueCells(value.amounts, currencies)
    case "count":
    case "rate":
    case "network":
      return [value.value]
    case "perCurrency":
      return [perCurrency(value.entries)]
    default:
      return [null]
  }
}

const isRevenue = (id: AdsColumnId) => {
  const def = columnDef(id)
  return def.kind === "own" && def.field === "revenue"
}

/** The Ads tab at its level: every matching row in the report's order, then the totals and the notes. */
export function attributedReportCsv(
  report: ReadyAttributed,
  input: AdsReportExportQuery,
): ReportCsv {
  const columns = input.columns as AdsColumnId[]
  const context: ColumnValueContext = {
    report: { ...report, page: 1, perPage: 1, totalCount: 0, pageCount: 0 },
    network: input.network ?? null,
  }
  const identity = IDENTITY_FIELDS[report.level]
  const defs = columns.map(columnDef)
  const hasCurrency = defs.some((def) => def.kind !== "own")
  const hasBudget = defs.some((def) => def.kind === "budget")
  const revenue = columns.some(isRevenue)
    ? revenueCurrencies([
        report.totals.revenueByCurrency,
        ...report.rows.map((row) => row.revenueByCurrency),
      ])
    : []
  const header = [
    "rowType",
    ...identity,
    ...(hasCurrency ? ["currency"] : []),
    ...(hasBudget ? ["budgetCurrency"] : []),
    ...columns.flatMap((id) =>
      isRevenue(id) ? revenueHeaders(revenue) : [columnDef(id).messageKey],
    ),
  ]
  const lead = (
    rowType: string,
    values: Row,
    currency: string | null | undefined,
    budgetCurrency: string | null | undefined,
  ): Row => [
    rowType,
    ...values,
    ...(hasCurrency ? [currency] : []),
    ...(hasBudget ? [budgetCurrency] : []),
  ]
  const rows = report.rows.map((row) => [
    ...lead(
      "row",
      identity.map((field) => row[field]),
      row.networkData?.currency,
      row.networkData?.budget?.currency,
    ),
    ...columns.flatMap((id) =>
      valueCells(rowColumnValue(id, row, context), revenue, () => null),
    ),
  ])

  // The network's totals are per currency: on the total row when there is one, else a row per currency.
  const totalCurrencies = report.totals.networkByCurrency.map((e) => e.currency)
  const single = totalCurrencies.length <= 1
  const totalValues = columns.map((id) => totalColumnValue(id, context))
  const emptyIdentity = identity.map(() => null)
  const total = [
    ...lead("total", emptyIdentity, single ? totalCurrencies[0] : null, null),
    ...totalValues.flatMap((value) =>
      valueCells(value, revenue, (entries) =>
        single ? (entries[0]?.value ?? null) : null,
      ),
    ),
  ]
  const perCurrencyTotals = single
    ? []
    : totalCurrencies.map((currency) => [
        ...lead("currencyTotal", emptyIdentity, currency, null),
        ...totalValues.flatMap((value) =>
          value.kind === "perCurrency"
            ? [
                value.entries.find((e) => e.currency === currency)?.value ??
                  null,
              ]
            : valueCells(value, revenue, () => null).map(() => null),
        ),
      ])
  return {
    csv: toFile([
      [header, ...rows, total, ...perCurrencyTotals],
      attributedNotes(report, input),
    ]),
    rowCount: rows.length,
  }
}

function attributedNotes(
  report: ReadyAttributed,
  input: AdsReportExportQuery,
): Row[] {
  const local = (instant: string) => localIsoTime(instant, report.timezone)
  return [
    ["report", "attributed"],
    ["level", report.level],
    ["from", local(report.effectiveRange.from)],
    ["to", local(report.effectiveRange.to)],
    ["expandedToWholeDays", yesNo(report.expandedToWholeDays)],
    ["timezone", report.timezone],
    ["dataAsOf", report.dataAsOf],
    ["provisionalSince", report.provisionalSince],
    ["attributionVersion", report.attributionVersion],
    ["phoneCountMode", report.phoneCountMode],
    ["conversationsCountedSince", report.coverage.countedSince],
    ["conversationsComplete", yesNo(report.coverage.complete)],
    ["conversationsCountedFrom", report.coverage.countedFrom],
    ["ordersCountedSince", report.orderCoverage.countedSince],
    ["ordersComplete", yesNo(report.orderCoverage.complete)],
    ["ordersCountedFrom", report.orderCoverage.countedFrom],
    ...filterNotes(input),
    [
      "sort",
      [
        input.sortBy ?? ATTRIBUTED_ADS_DEFAULT_SORT.sortBy,
        input.sortDirection ?? ATTRIBUTED_ADS_DEFAULT_SORT.sortDirection,
        input.sortCurrency,
      ]
        .filter(Boolean)
        .join(" "),
    ],
    ...report.networkCoverage.map(
      (entry): Row => [
        `network.${entry.network}`,
        [
          entry.state,
          entry.reason,
          entry.metricBasis,
          entry.reachNotRead ? `reachNotRead:${entry.reachNotRead}` : undefined,
          entry.gmvMaxNotIncluded ? "gmvMaxNotIncluded" : undefined,
          entry.isStale ? "stale" : undefined,
          entry.dataAsOf ? `dataAsOf:${entry.dataAsOf}` : undefined,
        ]
          .filter(Boolean)
          .join(" "),
      ],
    ),
    [
      "emptyCell",
      "Not known or not available for this network, level or filter; never 0",
    ],
    ...(report.phoneCountMode === "perMessage"
      ? []
      : [
          [
            "phonesTotal",
            "Distinct phones over every matching row, not the sum of the rows",
          ],
        ]),
  ]
}

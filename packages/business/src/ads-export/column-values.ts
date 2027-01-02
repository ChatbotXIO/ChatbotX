import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import type {
  AttributedAdsLevel,
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "../ads-attribution/attributed-ads-schema"
import {
  type AdsColumnId,
  type ColumnCapability,
  capabilityColumn,
  capabilityOf,
  columnDef,
  fieldFor,
  type NetworkFormat,
  type OwnField,
  supportsLevel,
} from "./columns"

/**
 * What one Ads report column holds for a row or for the totals, before any
 * formatting: the table formats it for the screen and the CSV export writes
 * it raw. One projection, so a cell and its file value never disagree. A
 * value that is not known is `missing` with its reason, never 0.
 */

type Network = ContactActivityAdProvider
type NetworkData = NonNullable<AttributedAdsRow["networkData"]>
export type AttributedAdsBudget = NonNullable<NetworkData["budget"]>
type Totals = ReadyAdsAttributedAds["totals"]
type NetworkEntry = Totals["networkByCurrency"][number]

/** Why a column has no value. */
export type ColumnMissing =
  | { reason: "notCounted"; coverage: "conversations" | "orders" }
  | {
      reason:
        | "notConnected"
        | "notReadYet"
        | "unavailable"
        | "narrowed"
        | "notReturned"
        | "reachRangeTooLong"
        | "reachReadInParts"
      network: Network
    }
  /** The network does not have the column (`levels` empty) or not at this level. */
  | {
      reason: "unsupported"
      network: Network
      levels: readonly AttributedAdsLevel[]
    }
  | {
      reason:
        | "noNetwork"
        | "noBudget"
        | "otherCurrency"
        | "summedAds"
        | "noTotal"
        | "noNetworkData"
        | "noTotalReach"
        | "acrossNetworks"
        | "severalCurrencies"
    }

export type ColumnValue =
  /** One of our counts. */
  | { kind: "count"; value: number }
  /** The close rate, a fraction (0.75 = 75%). */
  | { kind: "rate"; value: number }
  /** Our revenue, one amount per currency, never added across currencies. */
  | { kind: "amounts"; amounts: { currency: string; amount: string }[] }
  /** A number of the network's (or ours per its spend) in `currency`; `budget` for the budget amount. */
  | {
      kind: "network"
      value: number
      format: NetworkFormat
      currency: string
      budget?: AttributedAdsBudget
    }
  /** A total per currency of the network's numbers; null where it has none. */
  | {
      kind: "perCurrency"
      format: NetworkFormat
      entries: { currency: string; value: number | null }[]
    }
  | { kind: "missing"; missing: ColumnMissing }
  /** Known, but nothing to show: a division by zero, no remaining budget. */
  | { kind: "none" }

export type ColumnValueContext = {
  report: ReadyAdsAttributedAds
  /** The network picked in the filter; null for all. */
  network: Network | null
}

const NONE: ColumnValue = { kind: "none" }
const missing = (value: ColumnMissing): ColumnValue => ({
  kind: "missing",
  missing: value,
})
const NOT_COUNTED: ColumnValue = missing({
  reason: "notCounted",
  coverage: "conversations",
})
const ORDERS_NOT_COUNTED: ColumnValue = missing({
  reason: "notCounted",
  coverage: "orders",
})

/**
 * Revenue in the spend's currency as a number: null when not counted,
 * `otherCurrency` when there is none in it but some in another (never 0:
 * revenue / spend would then read as no return), 0 when there is none at all.
 */
function revenueIn(
  revenue: AttributedAdsRow["revenueByCurrency"],
  currency: string,
): number | null | "otherCurrency" {
  if (revenue === null) {
    return null
  }
  const entry = revenue.find((item) => item.currency === currency)
  if (entry) {
    return Number(entry.amount)
  }
  return revenue.length > 0 ? "otherCurrency" : 0
}

type OwnMetrics = Pick<
  AttributedAdsRow,
  | "conversations"
  | "phones"
  | "newOrders"
  | "closedOrders"
  | "unknownOrders"
  | "closeRate"
  | "revenueByCurrency"
>

/** One of our numbers of a row or of the totals: missing when the range is not counted. */
function ownValue(
  field: OwnField,
  metrics: OwnMetrics,
  report: ReadyAdsAttributedAds,
): ColumnValue {
  switch (field) {
    case "conversations":
    case "phones": {
      const value = metrics[field]
      return value === null ? NOT_COUNTED : { kind: "count", value }
    }
    case "closeRate":
      if (metrics.closeRate !== null) {
        return { kind: "rate", value: metrics.closeRate }
      }
      // A null rate with some of the range counted is a division by zero, not a gap.
      return report.orderCoverage.countedFrom === null
        ? ORDERS_NOT_COUNTED
        : NONE
    case "revenue":
      return metrics.revenueByCurrency === null
        ? ORDERS_NOT_COUNTED
        : { kind: "amounts", amounts: metrics.revenueByCurrency }
    default: {
      const value = metrics[field]
      return value === null ? ORDERS_NOT_COUNTED : { kind: "count", value }
    }
  }
}

type NetworkColumnDef = Parameters<typeof capabilityColumn>[0]

/**
 * A row's network data for a column, or why there is none: no network, not
 * connected, not read yet, not at this level (`networkCapabilities`), not
 * readable now, not shown with a channel or inbox filter, or not returned.
 */
function networkDataFor(
  row: AttributedAdsRow,
  column: NetworkColumnDef,
  report: ReadyAdsAttributedAds,
): { data: NetworkData; network: Network } | { value: ColumnValue } {
  const { network } = row
  if (network === null) {
    return { value: missing({ reason: "noNetwork" }) }
  }
  const coverage = report.networkCoverage.find(
    (entry) => entry.network === network,
  )
  if (!coverage || coverage.state === "notConnected") {
    return { value: missing({ reason: "notConnected", network }) }
  }
  if (coverage.state === "unavailable" && coverage.reason === "notSupported") {
    return { value: missing({ reason: "notReadYet", network }) }
  }
  const capability: ColumnCapability | undefined = capabilityOf(
    report,
    network,
    capabilityColumn(column, network),
  )
  const levels = capability?.levels ?? []
  if (!supportsLevel(capability, report.level)) {
    return { value: missing({ reason: "unsupported", network, levels }) }
  }
  const data = row.networkData
  if (data) {
    return { data, network }
  }
  if (coverage.state === "unavailable") {
    return { value: missing({ reason: "unavailable", network }) }
  }
  // Read, but these rows carry none: a whole campaign's spend is never shown as filtered spend.
  if (coverage.metricBasis === null) {
    return { value: missing({ reason: "narrowed", network }) }
  }
  return { value: missing({ reason: "notReturned", network }) }
}

const SPEND_COLUMN = columnDef("spend") as Extract<
  ReturnType<typeof columnDef>,
  { kind: "metric" }
>

function budgetValue(
  part: "amount" | "remaining",
  budget: AttributedAdsBudget | null | undefined,
): ColumnValue {
  if (!budget) {
    return part === "amount" ? missing({ reason: "noBudget" }) : NONE
  }
  const value = part === "amount" ? budget.amount : budget.remaining
  if (value === null) {
    return NONE
  }
  return {
    kind: "network",
    value,
    format: "money",
    currency: budget.currency,
    ...(part === "amount" ? { budget } : {}),
  }
}

/** Ours per the network's spend on one row. */
function perSpendValue(
  ratio: "costPerClosedOrder" | "revenuePerSpend",
  row: AttributedAdsRow,
  data: NetworkData,
): ColumnValue {
  if (ratio === "costPerClosedOrder") {
    if (row.closedOrders === null) {
      return ORDERS_NOT_COUNTED
    }
    return row.closedOrders === 0
      ? NONE
      : {
          kind: "network",
          value: data.spend / row.closedOrders,
          format: "money",
          currency: data.currency,
        }
  }
  const revenue = revenueIn(row.revenueByCurrency, data.currency)
  if (revenue === null) {
    return ORDERS_NOT_COUNTED
  }
  if (revenue === "otherCurrency") {
    return missing({ reason: "otherCurrency" })
  }
  return data.spend === 0
    ? NONE
    : {
        kind: "network",
        value: revenue / data.spend,
        format: "decimal",
        currency: data.currency,
      }
}

/** The value of one column in one row. */
export function rowColumnValue(
  id: AdsColumnId,
  row: AttributedAdsRow,
  { report }: ColumnValueContext,
): ColumnValue {
  const def = columnDef(id)
  if (def.kind === "own") {
    return ownValue(def.field, row, report)
  }
  const found = networkDataFor(
    row,
    def.kind === "perSpend" ? SPEND_COLUMN : def,
    report,
  )
  if ("value" in found) {
    return found.value
  }
  const { data, network } = found
  if (def.kind === "budget") {
    return budgetValue(def.part, data.budget)
  }
  if (def.kind === "perSpend") {
    return perSpendValue(def.ratio, row, data)
  }
  const value = data[fieldFor(def, network)]
  if (value !== null) {
    return {
      kind: "network",
      value,
      format: def.format,
      currency: data.currency,
    }
  }
  const coverage = report.networkCoverage.find(
    (entry) => entry.network === network,
  )
  // Reach is a count of people: a parent row summed from its ads has none.
  if (
    (def.field === "reach" || def.field === "frequency") &&
    coverage?.metricBasis === "summedAds"
  ) {
    return missing({ reason: "summedAds" })
  }
  if (def.field === "reach" && coverage?.reachNotRead === "rangeTooLong") {
    return missing({ reason: "reachRangeTooLong", network })
  }
  if (def.field === "reach" && coverage?.reachNotRead === "readInParts") {
    return missing({ reason: "reachReadInParts", network })
  }
  return NONE
}

/** The capability rule of a column for the totals: of the network picked, else of any network that has it. */
function totalsRule(
  report: ReadyAdsAttributedAds,
  network: Network | null,
  column: (network: Network) => Parameters<typeof capabilityOf>[2],
): ColumnCapability | undefined {
  const networks = network
    ? [network]
    : report.networkCapabilities.map((entry) => entry.network)
  for (const candidate of networks) {
    const capability = capabilityOf(report, candidate, column(candidate))
    if (capability) {
      return capability
    }
  }
  return
}

/** A total per currency of the network's numbers. */
function perCurrency(
  entries: readonly NetworkEntry[],
  format: NetworkFormat,
  value: (entry: NetworkEntry) => number | null,
): ColumnValue {
  if (entries.length === 0) {
    return missing({ reason: "noNetworkData" })
  }
  return {
    kind: "perCurrency",
    format,
    entries: entries.map((entry) => ({
      currency: entry.currency,
      value: value(entry),
    })),
  }
}

/** Ours per the network's spend over every matching row. */
function perSpendTotal(
  ratio: "costPerClosedOrder" | "revenuePerSpend",
  totals: Totals,
): ColumnValue {
  const entries = totals.networkByCurrency
  const { closedOrders, revenueByCurrency } = totals
  if (closedOrders === null || revenueByCurrency === null) {
    return ORDERS_NOT_COUNTED
  }
  if (ratio === "revenuePerSpend") {
    // As on a row: revenue only in another currency than a spend is no ratio, never 0.
    if (
      entries.some(
        (entry) =>
          revenueIn(revenueByCurrency, entry.currency) === "otherCurrency",
      )
    ) {
      return missing({ reason: "otherCurrency" })
    }
    return perCurrency(entries, "decimal", (entry) => {
      const revenue = revenueIn(revenueByCurrency, entry.currency)
      return typeof revenue === "number" && entry.spend !== 0
        ? revenue / entry.spend
        : null
    })
  }
  // Closed orders have no currency: one spend currency only.
  if (entries.length > 1) {
    return missing({ reason: "severalCurrencies" })
  }
  return perCurrency(entries, "money", (entry) =>
    closedOrders === 0 ? null : entry.spend / closedOrders,
  )
}

/**
 * The totals of one column over every matching row, by the API's rules:
 * ours are sums (phones recounted), the network's one entry per currency, and
 * only with one network picked when networks count it differently; reach,
 * frequency and budgets have none.
 */
export function totalColumnValue(
  id: AdsColumnId,
  { report, network }: ColumnValueContext,
): ColumnValue {
  const { totals } = report
  const def = columnDef(id)
  if (def.kind === "own") {
    return ownValue(def.field, totals, report)
  }
  if (def.kind === "budget") {
    return missing({ reason: "noTotal" })
  }
  if (def.kind === "perSpend") {
    return perSpendTotal(def.ratio, totals)
  }
  const rule = totalsRule(report, network, (candidate) =>
    fieldFor(def, candidate),
  )
  if (!rule) {
    return missing({ reason: "noNetworkData" })
  }
  if (rule.totals === "none") {
    return missing({ reason: "noTotalReach" })
  }
  if (rule.totals === "singleNetwork" && network === null) {
    return missing({ reason: "acrossNetworks" })
  }
  const field = network ? fieldFor(def, network) : def.field
  if (field === "reach" || field === "frequency") {
    return missing({ reason: "noTotalReach" })
  }
  // A count has no currency: ad accounts in several currencies add up to one
  // number, over the accounts the network gave it for (as Ads Manager sums).
  if (def.format === "count" && totals.networkByCurrency.length > 1) {
    const counts = totals.networkByCurrency
      .map((entry) => entry[field])
      .filter((value): value is number => typeof value === "number")
    if (counts.length === 0) {
      return missing({ reason: "noNetworkData" })
    }
    return {
      kind: "count",
      value: counts.reduce((sum, value) => sum + value, 0),
    }
  }
  return perCurrency(
    totals.networkByCurrency,
    def.format,
    (entry) => entry[field],
  )
}

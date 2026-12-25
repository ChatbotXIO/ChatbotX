import type { OrderCountRow } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { byNetwork } from "./network-order"
import type { AdsTimeOrderMetrics } from "./time-report-schema"

type OrderCoverage = AdsTimeOrderMetrics["orderCoverage"]

/** Revenue is stored with 6 decimals. */
const AMOUNT_SCALE = 6
const TRAILING_ZEROS = /0+$/
const AMOUNT_UNIT = 10n ** BigInt(AMOUNT_SCALE)

export const toUnits = (amount: string): bigint => {
  const [whole = "0", fraction = ""] = amount.split(".")
  return (
    BigInt(whole) * AMOUNT_UNIT +
    BigInt(fraction.padEnd(AMOUNT_SCALE, "0").slice(0, AMOUNT_SCALE))
  )
}

/** A decimal string without trailing zeros: `12.500000` is `12.5`, `3.000000` is `3`. */
export const fromUnits = (units: bigint): string => {
  const whole = units / AMOUNT_UNIT
  const fraction = (units % AMOUNT_UNIT)
    .toString()
    .padStart(AMOUNT_SCALE, "0")
    .replace(TRAILING_ZEROS, "")
  return fraction ? `${whole}.${fraction}` : `${whole}`
}

export type OrderCounts = {
  newOrders: number
  closedOrders: number
  unknownOrders: number
}

/** The sum of order counts; a null count (not counted) adds nothing. */
export const sumOrderCounts = (
  rows: readonly { [K in keyof OrderCounts]: number | null }[],
): OrderCounts =>
  rows.reduce<OrderCounts>(
    (sum, row) => ({
      newOrders: sum.newOrders + (row.newOrders ?? 0),
      closedOrders: sum.closedOrders + (row.closedOrders ?? 0),
      unknownOrders: sum.unknownOrders + (row.unknownOrders ?? 0),
    }),
    { newOrders: 0, closedOrders: 0, unknownOrders: 0 },
  )

/** Adds `amount` (a decimal text) to the revenue in `currency`. */
export const addRevenue = (
  revenue: Map<string, bigint>,
  currency: string,
  amount: string,
): void => {
  revenue.set(currency, (revenue.get(currency) ?? 0n) + toUnits(amount))
}

/** Revenue per currency, sorted by currency. */
export const revenueByCurrencyOf = (
  revenue: ReadonlyMap<string, bigint>,
): { currency: string; amount: string }[] =>
  [...revenue]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, units]) => ({ currency, amount: fromUnits(units) }))

/** Closed orders over the orders whose acceptance time is known. */
const closeRateOf = (counts: OrderCounts): number | null => {
  const known = counts.newOrders - counts.unknownOrders
  return known > 0 ? counts.closedOrders / known : null
}

/** The order numbers of counted orders: the counts, the close rate and the revenue. */
export const orderCountMetricsOf = (
  counts: OrderCounts,
  revenue: ReadonlyMap<string, bigint>,
): OrderCounts & {
  closeRate: number | null
  revenueByCurrency: { currency: string; amount: string }[]
} => ({
  ...counts,
  closeRate: closeRateOf(counts),
  revenueByCurrency: revenueByCurrencyOf(revenue),
})

/** The order numbers of a period that is not fully counted for orders. */
export const NOT_COUNTED_ORDER_COUNTS = {
  newOrders: null,
  closedOrders: null,
  unknownOrders: null,
  closeRate: null,
  revenueByCurrency: null,
} as const

/**
 * The order numbers of one bucket (or, with a null `bucket`, of the whole
 * range: the sum of its buckets), or nulls when the period is not fully
 * counted for orders.
 */
export const orderMetricsOf = (input: {
  rows: OrderCountRow[]
  /** The bucket's position among the counted buckets; null is the whole range. */
  bucket: number | null
  coverage: OrderCoverage
}): AdsTimeOrderMetrics => {
  if (!input.coverage.complete) {
    return {
      ...NOT_COUNTED_ORDER_COUNTS,
      ordersByNetwork: null,
      orderCoverage: input.coverage,
    }
  }
  const rows = input.rows.filter(
    (row) => input.bucket === null || row.bucket === input.bucket,
  )
  const byNetworkTotals = new Map<OrderCountRow["network"], OrderCounts>()
  const revenue = new Map<string, bigint>()
  for (const row of rows) {
    const counts = byNetworkTotals.get(row.network)
    byNetworkTotals.set(
      row.network,
      sumOrderCounts(counts ? [counts, row] : [row]),
    )
    if (row.currency !== null && row.closedOrders > 0) {
      addRevenue(revenue, row.currency, row.revenue)
    }
  }
  const ordersByNetwork = [...byNetworkTotals]
    .map(([network, counts]) => ({ network, ...counts }))
    .sort(byNetwork)
  return {
    ...orderCountMetricsOf(sumOrderCounts(ordersByNetwork), revenue),
    ordersByNetwork,
    orderCoverage: input.coverage,
  }
}

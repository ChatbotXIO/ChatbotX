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

/** Closed orders over the orders whose acceptance time is known. */
export const closeRateOf = (input: {
  newOrders: number
  closedOrders: number
  unknownOrders: number
}): number | null => {
  const known = input.newOrders - input.unknownOrders
  return known > 0 ? input.closedOrders / known : null
}

const notCountedOrders = (
  orderCoverage: OrderCoverage,
): AdsTimeOrderMetrics => ({
  newOrders: null,
  closedOrders: null,
  unknownOrders: null,
  closeRate: null,
  revenueByCurrency: null,
  ordersByNetwork: null,
  orderCoverage,
})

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
    return notCountedOrders(input.coverage)
  }
  const rows = input.rows.filter(
    (row) => input.bucket === null || row.bucket === input.bucket,
  )
  const byNetworkTotals = new Map<
    OrderCountRow["network"],
    { newOrders: number; closedOrders: number; unknownOrders: number }
  >()
  const revenue = new Map<string, bigint>()
  for (const row of rows) {
    const network = byNetworkTotals.get(row.network) ?? {
      newOrders: 0,
      closedOrders: 0,
      unknownOrders: 0,
    }
    network.newOrders += row.newOrders
    network.closedOrders += row.closedOrders
    network.unknownOrders += row.unknownOrders
    byNetworkTotals.set(row.network, network)
    if (row.currency !== null && row.closedOrders > 0) {
      revenue.set(
        row.currency,
        (revenue.get(row.currency) ?? 0n) + toUnits(row.revenue),
      )
    }
  }
  const ordersByNetwork = [...byNetworkTotals]
    .map(([network, counts]) => ({ network, ...counts }))
    .sort(byNetwork)
  const totals = ordersByNetwork.reduce(
    (sum, row) => ({
      newOrders: sum.newOrders + row.newOrders,
      closedOrders: sum.closedOrders + row.closedOrders,
      unknownOrders: sum.unknownOrders + row.unknownOrders,
    }),
    { newOrders: 0, closedOrders: 0, unknownOrders: 0 },
  )
  return {
    ...totals,
    closeRate: closeRateOf(totals),
    revenueByCurrency: [...revenue]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, units]) => ({ currency, amount: fromUnits(units) })),
    ordersByNetwork,
    orderCoverage: input.coverage,
  }
}

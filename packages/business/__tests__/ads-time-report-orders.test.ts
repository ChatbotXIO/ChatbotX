import type { OrderCountRow } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { describe, expect, test } from "vitest"
import { orderMetricsOf } from "../src/ads-attribution/time-report-orders"

const coverage = {
  countedSince: "2026-12-01T00:00:00.000Z",
  complete: true,
}

const row = (overrides: Partial<OrderCountRow> = {}): OrderCountRow => ({
  bucket: 1,
  network: "meta",
  currency: "USD",
  newOrders: 0,
  closedOrders: 0,
  unknownOrders: 0,
  revenue: "0",
  ...overrides,
})

describe("orderMetricsOf", () => {
  test("10 new orders, 2 of unknown acceptance and 6 closed make a 75% close rate", () => {
    const metrics = orderMetricsOf({
      rows: [
        row({
          newOrders: 10,
          closedOrders: 6,
          unknownOrders: 2,
          revenue: "600",
        }),
      ],
      bucket: 1,
      coverage,
    })

    expect(metrics).toMatchObject({
      newOrders: 10,
      closedOrders: 6,
      unknownOrders: 2,
      closeRate: 0.75,
    })
  })

  test("the close rate is null when every new order is unknown", () => {
    const metrics = orderMetricsOf({
      rows: [row({ newOrders: 3, unknownOrders: 3 })],
      bucket: 1,
      coverage,
    })

    expect(metrics.closeRate).toBeNull()
  })

  test("a covered period with no orders has zeros and empty lists, not nulls", () => {
    const metrics = orderMetricsOf({ rows: [], bucket: 1, coverage })

    expect(metrics).toEqual({
      newOrders: 0,
      closedOrders: 0,
      unknownOrders: 0,
      closeRate: null,
      revenueByCurrency: [],
      ordersByNetwork: [],
      orderCoverage: coverage,
    })
  })

  test("a period that is not fully counted has null numbers and keeps its coverage", () => {
    const notCounted = { countedSince: null, complete: false }

    const metrics = orderMetricsOf({
      rows: [row({ newOrders: 5 })],
      bucket: 1,
      coverage: notCounted,
    })

    expect(metrics).toEqual({
      newOrders: null,
      closedOrders: null,
      unknownOrders: null,
      closeRate: null,
      revenueByCurrency: null,
      ordersByNetwork: null,
      orderCoverage: notCounted,
    })
  })

  test("revenue is kept per currency and never added across them", () => {
    const metrics = orderMetricsOf({
      rows: [
        row({ closedOrders: 1, currency: "USD", revenue: "10.5" }),
        row({ closedOrders: 1, currency: "VND", revenue: "250000" }),
        row({
          network: "google",
          closedOrders: 2,
          currency: "USD",
          revenue: "4.25",
        }),
      ],
      bucket: 1,
      coverage,
    })

    expect(metrics.revenueByCurrency).toEqual([
      { currency: "USD", amount: "14.75" },
      { currency: "VND", amount: "250000" },
    ])
  })

  test("amounts are summed exactly, with no float error and no trailing zeros", () => {
    const metrics = orderMetricsOf({
      rows: [
        row({ closedOrders: 1, revenue: "0.100000" }),
        row({ bucket: 2, closedOrders: 1, revenue: "0.200000" }),
        row({ bucket: 3, closedOrders: 1, revenue: "2.700000" }),
      ],
      bucket: null,
      coverage,
    })

    expect(metrics.revenueByCurrency).toEqual([
      { currency: "USD", amount: "3" },
    ])
  })

  test("a currency whose orders are all open has no revenue entry", () => {
    const metrics = orderMetricsOf({
      rows: [row({ newOrders: 2, currency: "EUR" })],
      bucket: 1,
      coverage,
    })

    expect(metrics.revenueByCurrency).toEqual([])
  })

  test("a bucket reads only its own rows, the whole range sums them and recomputes the rate", () => {
    const rows = [
      row({ bucket: 1, newOrders: 4, closedOrders: 2, unknownOrders: 0 }),
      row({ bucket: 2, newOrders: 6, closedOrders: 4, unknownOrders: 2 }),
    ]

    const first = orderMetricsOf({ rows, bucket: 1, coverage })
    const total = orderMetricsOf({ rows, bucket: null, coverage })

    expect(first).toMatchObject({ newOrders: 4, closeRate: 0.5 })
    expect(total).toMatchObject({
      newOrders: 10,
      closedOrders: 6,
      unknownOrders: 2,
      closeRate: 0.75,
    })
  })

  test("orders by network are summed per network, with a network the click did not name last", () => {
    const metrics = orderMetricsOf({
      rows: [
        row({ network: null, newOrders: 1 }),
        row({ network: "meta", newOrders: 2, closedOrders: 1 }),
        row({ network: "meta", currency: "VND", newOrders: 3 }),
        row({ network: "google", newOrders: 4, unknownOrders: 1 }),
      ],
      bucket: 1,
      coverage,
    })

    expect(metrics.ordersByNetwork).toEqual([
      { network: "google", newOrders: 4, closedOrders: 0, unknownOrders: 1 },
      { network: "meta", newOrders: 5, closedOrders: 1, unknownOrders: 0 },
      { network: null, newOrders: 1, closedOrders: 0, unknownOrders: 0 },
    ])
  })
})

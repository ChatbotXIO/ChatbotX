import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ findManyByNumbers: vi.fn() }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  orderRepository: { findManyByNumbers: mocks.findManyByNumbers },
}))

const { loadOrderFieldsByNumber, occurrenceTimeOf } = await import(
  "../src/meta-conversions/order-fields"
)
type OrderEventFields =
  import("../src/meta-conversions/order-fields").OrderEventFields

const at = (day: number) => new Date(Date.UTC(2026, 11, day))

const order = (over: Partial<OrderEventFields> = {}): OrderEventFields => ({
  id: "1",
  value: "10",
  currency: "USD",
  contentIds: null,
  contents: null,
  orderId: "5",
  placedAt: at(1),
  paymentMethod: "online",
  paidAt: null,
  statusTimes: {},
  ...over,
})

describe("occurrenceTimeOf: when the occurrence an event reports happened", () => {
  test("orderCreated is the time the order was placed", () => {
    expect(occurrenceTimeOf(order(), "orderCreated")).toEqual(at(1))
  })

  test.each([
    ["orderShipped", "shipped", at(3)],
    ["orderDelivered", "concluded", at(5)],
    ["orderCanceled", "cancelled", at(4)],
  ] as const)("%s is the time the order entered %s, not the time it was placed", (event, status, time) => {
    expect(
      occurrenceTimeOf(order({ statusTimes: { [status]: time } }), event),
    ).toEqual(time)
  })

  test("a status event for a status the order never reached has no time (the caller uses now)", () => {
    expect(occurrenceTimeOf(order(), "orderShipped")).toBeUndefined()
    expect(occurrenceTimeOf(order(), "orderDelivered")).toBeUndefined()
    expect(occurrenceTimeOf(order(), "orderCanceled")).toBeUndefined()
  })

  test("purchase on an online order is its paid time, the placed time when it was paid at placement", () => {
    expect(occurrenceTimeOf(order({ paidAt: at(2) }), "purchase")).toEqual(
      at(2),
    )
    expect(occurrenceTimeOf(order({ paidAt: at(1) }), "purchase")).toEqual(
      at(1),
    )
  })

  test("purchase on an unpaid online order has no time: it is never backdated to the placement", () => {
    expect(occurrenceTimeOf(order(), "purchase")).toBeUndefined()
  })

  test("purchase on cash on delivery is the time it was paid, else the time it was concluded, else none", () => {
    const cod = order({ paymentMethod: "cod" })
    expect(occurrenceTimeOf({ ...cod, paidAt: at(6) }, "purchase")).toEqual(
      at(6),
    )
    expect(
      occurrenceTimeOf(
        { ...cod, statusTimes: { concluded: at(5) } },
        "purchase",
      ),
    ).toEqual(at(5))
    expect(occurrenceTimeOf(cod, "purchase")).toBeUndefined()
  })

  test.each([
    "lead",
    "orderReturned",
    "custom",
  ])("%s has no order time", (event) => {
    expect(occurrenceTimeOf(order({ paidAt: at(2) }), event)).toBeUndefined()
  })
})

describe("loadOrderFieldsByNumber: the status times come from the history", () => {
  test("the newest row of a status wins, and statuses an event never reports are ignored", async () => {
    mocks.findManyByNumbers.mockResolvedValue([
      {
        id: "9",
        number: 5,
        total: 10,
        currency: "USD",
        createdAt: at(1),
        paymentMethod: "stripe",
        paidAt: at(1),
        items: [],
        // Newest first, as the repository returns it.
        history: [
          { toStatus: "shipped", createdAt: at(7) },
          { toStatus: "accepted", createdAt: at(4) },
          { toStatus: "shipped", createdAt: at(3) },
        ],
      },
    ])

    const fields = (
      await loadOrderFieldsByNumber({ workspaceId: "1", orderNumbers: [5] })
    ).get(5)

    expect(fields?.statusTimes).toEqual({ shipped: at(7) })
    expect(fields && occurrenceTimeOf(fields, "orderShipped")).toEqual(at(7))
    expect(fields && occurrenceTimeOf(fields, "purchase")).toEqual(at(1))
  })
})

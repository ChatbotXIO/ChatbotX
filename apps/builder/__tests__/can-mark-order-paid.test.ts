import { describe, expect, test } from "vitest"
import { canMarkOrderPaid } from "@/features/orders/lib/can-mark-paid"

const order = {
  source: "manual",
  status: "accepted",
  paymentMethod: "cod",
  paymentStatus: "unpaid",
} as const

describe("canMarkOrderPaid", () => {
  test.each([
    "accepted",
    "shipped",
    "concluded",
  ] as const)("offers it on an unpaid %s order", (status) => {
    expect(canMarkOrderPaid({ ...order, status })).toBe(true)
  })

  test.each([
    "pending",
    "cancelled",
  ] as const)("hides it on a %s order", (status) => {
    expect(canMarkOrderPaid({ ...order, status })).toBe(false)
  })

  test("hides it once paid, for an online payment and an external store", () => {
    expect(canMarkOrderPaid({ ...order, paymentStatus: "paid" })).toBe(false)
    expect(canMarkOrderPaid({ ...order, paymentMethod: "stripe" })).toBe(false)
    expect(canMarkOrderPaid({ ...order, source: "shopify" })).toBe(false)
  })
})

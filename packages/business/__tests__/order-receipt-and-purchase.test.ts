import { describe, expect, test, vi } from "vitest"

vi.mock("../src/meta-conversions/manual-event", () => ({
  sendManualEvent: vi.fn(),
}))
vi.mock("../src/contact-inbox/service", () => ({ contactInboxService: {} }))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))

import { buildOrderReceipt } from "../src/order/customer-messages"
import {
  isOrderPurchaseDue,
  orderPurchaseIdempotencyKey,
} from "../src/order/purchase-signal"

const order = {
  number: 6742,
  status: "accepted" as const,
  currency: "vnd",
  subtotal: 390_000,
  discountTotal: 20_000,
  shippingTotal: 30_000,
  serviceFeeTotal: 0,
  taxTotal: 0,
  couponDiscount: 0,
  discountCode: null,
  total: 400_000,
  customerName: "Lan",
  customerEmail: null,
  customerPhone: "0901234567",
  shippingType: "delivery" as const,
  shippingAddress: {
    line1: "12 Lê Lợi",
    line2: null,
    city: "Quận 1",
    state: "TP. Hồ Chí Minh",
    zip: null,
    country: "VN",
  },
  paymentMethod: "bankTransfer" as const,
  paymentStatus: "paid" as const,
  createdAt: new Date("2026-12-09T03:00:00Z"),
  items: [
    {
      name: "Áo thun",
      variantLabel: "Đỏ / M",
      quantity: 2,
      unitPrice: 195_000,
      imageUrl: null,
    },
  ],
}

describe("buildOrderReceipt", () => {
  test("a paid bank transfer reads as paid, in the store's language", () => {
    const receipt = buildOrderReceipt(order as never, { language: "vi" })
    expect(receipt).toMatchObject({
      orderNumber: "6742",
      recipientName: "Lan",
      currency: "VND",
      paymentMethod: "Đã thanh toán (Chuyển khoản)",
      placedAt: Math.floor(order.createdAt.getTime() / 1000),
      summary: {
        subtotal: 390_000,
        shippingCost: 30_000,
        totalTax: 0,
        totalCost: 400_000,
      },
      elements: [
        {
          title: "Áo thun",
          subtitle: "Đỏ / M",
          quantity: 2,
          price: 195_000,
          imageUrl: null,
        },
      ],
    })
    expect(receipt.adjustments).toHaveLength(1)
  })

  test("an address missing a part Messenger needs is left out", () => {
    expect(buildOrderReceipt(order as never, { language: "vi" }).address).toBe(
      null,
    )
  })

  test("an unpaid order shows the method alone", () => {
    const receipt = buildOrderReceipt(
      { ...order, paymentStatus: "unpaid" } as never,
      { language: "en" },
    )
    expect(receipt.paymentMethod).toBe("Bank transfer")
  })
})

describe("isOrderPurchaseDue", () => {
  const sale = {
    source: "manual" as const,
    status: "accepted" as const,
    paymentStatus: "paid" as const,
    contactInboxId: "42",
  }

  test("a confirmed, paid member order is a sale", () => {
    expect(isOrderPurchaseDue(sale)).toBe(true)
    expect(isOrderPurchaseDue({ ...sale, status: "concluded" })).toBe(true)
  })

  test.each([
    ["still pending", { status: "pending" as const }],
    ["unpaid", { paymentStatus: "unpaid" as const }],
    ["cancelled", { status: "cancelled" as const }],
    ["from the web shop", { source: "webshop" as const }],
    ["without a conversation", { contactInboxId: null }],
  ])("not when %s", (_label, change) => {
    expect(isOrderPurchaseDue({ ...sale, ...change } as never)).toBe(false)
  })

  test("one key per order", () => {
    expect(orderPurchaseIdempotencyKey("7")).toBe("order-purchase:7")
  })
})

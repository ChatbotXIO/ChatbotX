import { describe, expect, test, vi } from "vitest"
import { convertMessage } from "../src/handlers/message/outgoing-message"
import {
  buildOrderReceiptMessage,
  readOrderReceipt,
} from "../src/handlers/message/outgoing-message/send-order-receipt"

vi.mock("../src/apis/attachment", () => ({
  uploadAttachment: vi.fn().mockResolvedValue({ attachment_id: "att-1" }),
}))

const receipt = {
  orderNumber: "6742",
  recipientName: "Lan",
  currency: "VND",
  paymentMethod: "Đã thanh toán (Chuyển khoản)",
  placedAt: 1_765_000_000,
  address: null,
  elements: [
    {
      title: "Áo thun",
      subtitle: "Đỏ / M",
      quantity: 2,
      price: 150_000,
      imageUrl: "https://cdn.example.com/a.jpg",
    },
    {
      title: "Mũ",
      subtitle: null,
      quantity: 1,
      price: 90_000,
      imageUrl: "/storage/local.jpg",
    },
  ],
  summary: {
    subtotal: 390_000,
    shippingCost: 0,
    totalTax: 0,
    totalCost: 370_000,
  },
  adjustments: [{ name: "Giảm giá", amount: 20_000 }],
}

const message = (contentAttributes: unknown) =>
  ({
    contentType: "text",
    text: "Đơn #6742 đã được xác nhận",
    attachments: [],
    contentAttributes,
  }) as never

describe("order receipt message", () => {
  test("reads the receipt a message carries", () => {
    expect(readOrderReceipt(message({ orderReceipt: receipt }))).toEqual(
      receipt,
    )
  })

  test("a message without a valid receipt is not one", () => {
    expect(readOrderReceipt(message(null))).toBeNull()
    expect(
      readOrderReceipt(message({ orderReceipt: { ...receipt, elements: [] } })),
    ).toBeNull()
  })

  test("builds Messenger's receipt template", () => {
    const payload = buildOrderReceiptMessage(receipt).attachment?.payload
    expect(payload).toMatchObject({
      template_type: "receipt",
      recipient_name: "Lan",
      order_number: "6742",
      currency: "VND",
      payment_method: "Đã thanh toán (Chuyển khoản)",
      timestamp: "1765000000",
      summary: {
        subtotal: 390_000,
        shipping_cost: 0,
        total_tax: 0,
        total_cost: 370_000,
      },
      adjustments: [{ name: "Giảm giá", amount: 20_000 }],
    })
    expect(payload).not.toHaveProperty("address")
    expect(payload?.elements).toEqual([
      {
        title: "Áo thun",
        subtitle: "Đỏ / M",
        quantity: 2,
        price: 150_000,
        currency: "VND",
        image_url: "https://cdn.example.com/a.jpg",
      },
      // A relative image path is not a web URL Messenger can fetch.
      { title: "Mũ", quantity: 1, price: 90_000, currency: "VND" },
    ])
  })

  test("convertMessage sends the receipt instead of the text", () => {
    const sent = [...convertMessage(message({ orderReceipt: receipt }))]
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      attachment: { payload: { template_type: "receipt" } },
    })
  })
})

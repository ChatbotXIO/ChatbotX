import type { OutgoingMessage } from "@chatbotx.io/sdk"
import { z } from "zod"
import type { FacebookMessage } from "../../../schema"

/** Messenger's limit on a receipt's items. */
const MAX_RECEIPT_ELEMENTS = 100

/**
 * The order a message confirms, as `contentAttributes.orderReceipt` carries it
 * (`buildOrderReceipt` in the business package). Amounts are in major units.
 */
const orderReceiptSchema = z.object({
  orderNumber: z.string().min(1),
  recipientName: z.string().min(1),
  currency: z.string().min(3),
  paymentMethod: z.string().min(1),
  placedAt: z.number().int().nonnegative(),
  address: z
    .object({
      street1: z.string().min(1),
      street2: z.string().nullable(),
      city: z.string().min(1),
      state: z.string().min(1),
      postalCode: z.string().min(1),
      country: z.string().min(1),
    })
    .nullable(),
  elements: z
    .array(
      z.object({
        title: z.string().min(1),
        subtitle: z.string().nullable(),
        quantity: z.number(),
        price: z.number(),
        imageUrl: z.string().nullable(),
      }),
    )
    .min(1),
  summary: z.object({
    subtotal: z.number(),
    shippingCost: z.number(),
    totalTax: z.number(),
    totalCost: z.number(),
  }),
  adjustments: z.array(z.object({ name: z.string(), amount: z.number() })),
})
export type OrderReceipt = z.infer<typeof orderReceiptSchema>

/** The receipt a message carries, or null for any other message (or a malformed one, sent as text). */
export const readOrderReceipt = (
  message: Pick<OutgoingMessage, "contentAttributes">,
): OrderReceipt | null => {
  const parsed = orderReceiptSchema.safeParse(
    message.contentAttributes?.orderReceipt,
  )
  return parsed.success ? parsed.data : null
}

const isHttpUrl = (value: string | null): value is string => {
  if (!value) {
    return false
  }
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

/**
 * The order as Messenger's receipt template, which the customer sees as an
 * "Order confirmation" card in their own language. A field Messenger would
 * reject (an address missing a part, an image that is not a web URL) is left
 * out rather than failing the send.
 */
export const buildOrderReceiptMessage = (
  receipt: OrderReceipt,
): FacebookMessage => ({
  attachment: {
    type: "template",
    payload: {
      template_type: "receipt",
      recipient_name: receipt.recipientName,
      order_number: receipt.orderNumber,
      currency: receipt.currency,
      payment_method: receipt.paymentMethod,
      timestamp: String(receipt.placedAt),
      ...(receipt.address
        ? {
            address: {
              street_1: receipt.address.street1,
              ...(receipt.address.street2
                ? { street_2: receipt.address.street2 }
                : {}),
              city: receipt.address.city,
              postal_code: receipt.address.postalCode,
              state: receipt.address.state,
              country: receipt.address.country,
            },
          }
        : {}),
      elements: receipt.elements.slice(0, MAX_RECEIPT_ELEMENTS).map((item) => ({
        title: item.title,
        ...(item.subtitle ? { subtitle: item.subtitle } : {}),
        quantity: item.quantity,
        price: item.price,
        currency: receipt.currency,
        ...(isHttpUrl(item.imageUrl) ? { image_url: item.imageUrl } : {}),
      })),
      summary: {
        subtotal: receipt.summary.subtotal,
        shipping_cost: receipt.summary.shippingCost,
        total_tax: receipt.summary.totalTax,
        total_cost: receipt.summary.totalCost,
      },
      ...(receipt.adjustments.length > 0
        ? { adjustments: receipt.adjustments }
        : {}),
    },
  },
})

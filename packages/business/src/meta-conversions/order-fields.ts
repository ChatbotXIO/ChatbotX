import { orderRepository } from "@chatbotx.io/database/repositories"
import {
  MAX_PURCHASE_CONTENT_ID_LENGTH,
  type PurchaseContentItem,
  purchaseContentItemsSchema,
} from "@chatbotx.io/utils/meta-capi"

/** What a ChatbotX order contributes to an event: its real amount, currency, lines and number. */
export type OrderEventFields = {
  /** The ChatbotX `Order.id`, stored on the event so it can be found by its order. */
  id: string
  value: string
  currency: string
  /** Product ids of the lines (the line name when its product was deleted); null with `contents`. */
  contentIds: string[] | null
  /** The order lines with their quantity and unit price; null when the order has no sendable lines. */
  contents: PurchaseContentItem[] | null
  orderId: string
  /** When the order was placed. */
  placedAt: Date
  paymentMethod: "cod" | "online"
  /** When the payment was received; null while unpaid. */
  paidAt: Date | null
  /** When the order last entered each status (the newest history row of that status). */
  statusTimes: Partial<Record<"shipped" | "concluded" | "cancelled", Date>>
}

type OrderWithHistory = Awaited<
  ReturnType<typeof orderRepository.findManyByNumbers>
>[number]

/** An order with its lines; the status history only where the caller needs occurrence times. */
type OrderWithLines = Omit<OrderWithHistory, "history"> &
  Partial<Pick<OrderWithHistory, "history">>

/**
 * The lines of an order as event contents, valid for `purchaseContentItemsSchema`
 * (the one place both the manual and the offline path read order lines).
 * Synced Shopify/Woo orders can have no lines, hundreds, or a line with quantity
 * 0. A list the schema refuses is dropped whole rather than repaired, because a
 * partial list would not add up to the order's value; the event still carries that
 * value. Only an id longer than the limit (a product name used as id) is cut.
 */
export const orderContents = (
  order: Pick<OrderWithLines, "items">,
): Pick<OrderEventFields, "contentIds" | "contents"> => {
  const parsed = purchaseContentItemsSchema.safeParse(
    order.items.map((item) => ({
      id: (item.productId ?? item.name)
        .trim()
        .slice(0, MAX_PURCHASE_CONTENT_ID_LENGTH),
      quantity: item.quantity,
      itemPrice: item.unitPrice,
    })),
  )
  return parsed.success
    ? { contentIds: parsed.data.map((line) => line.id), contents: parsed.data }
    : { contentIds: null, contents: null }
}

const statusTimesOf = (
  history: OrderWithHistory["history"],
): OrderEventFields["statusTimes"] => {
  const times: OrderEventFields["statusTimes"] = {}
  // Newest first, so the first row seen per status is its latest transition.
  for (const row of history) {
    if (
      (row.toStatus === "shipped" ||
        row.toStatus === "concluded" ||
        row.toStatus === "cancelled") &&
      !times[row.toStatus]
    ) {
      times[row.toStatus] = row.createdAt
    }
  }

  return times
}

const toFields = (order: OrderWithLines): OrderEventFields => ({
  id: order.id,
  value: String(order.total),
  currency: order.currency,
  ...orderContents(order),
  orderId: String(order.number),
  placedAt: order.createdAt,
  paymentMethod: order.paymentMethod === "cod" ? "cod" : "online",
  paidAt: order.paidAt,
  statusTimes: statusTimesOf(order.history ?? []),
})

/**
 * When the occurrence an event reports happened, from the order: the time it was placed
 * (`orderCreated`), the time money was received (`purchase`: the paid time, set at
 * placement for an order paid then; none while an online order is unpaid; for cash on
 * delivery the time it was paid or concluded), or the time the order entered the matching status. Undefined when the
 * order has no such time (a lead, a custom event, a return, a status never reached): the
 * caller then defaults to now.
 */
export const occurrenceTimeOf = (
  order: OrderEventFields,
  event: string,
): Date | undefined => {
  switch (event) {
    case "orderCreated":
      return order.placedAt
    case "purchase":
      // An online order is paid when `paidAt` is set (at placement if paid then, else when
      // the payment landed); an unpaid one has no purchase time yet, never its placed time.
      return order.paymentMethod === "cod"
        ? (order.paidAt ?? order.statusTimes.concluded)
        : (order.paidAt ?? undefined)
    case "orderShipped":
      return order.statusTimes.shipped
    case "orderDelivered":
      return order.statusTimes.concluded
    case "orderCanceled":
      return order.statusTimes.cancelled
    default:
      return
  }
}

/** The order of the workspace with this number, or null; never an order of another workspace. */
export async function loadOrderFields(input: {
  workspaceId: string
  orderNumber: number
}): Promise<OrderEventFields | null> {
  const order = await orderRepository.findByNumber({
    workspaceId: input.workspaceId,
    number: input.orderNumber,
  })
  return order ? toFields(order) : null
}

/** `loadOrderFields` for many numbers with one query, keyed by order number. */
export async function loadOrderFieldsByNumber(input: {
  workspaceId: string
  orderNumbers: number[]
}): Promise<Map<number, OrderEventFields>> {
  const orders = await orderRepository.findManyByNumbers({
    workspaceId: input.workspaceId,
    numbers: [...new Set(input.orderNumbers)],
  })
  return new Map(orders.map((order) => [order.number, toFields(order)]))
}

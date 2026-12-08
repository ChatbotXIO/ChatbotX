import {
  isAwaitingOnlinePayment,
  isOnlinePaymentMethod,
  type OrderStatus,
} from "@chatbotx.io/database/partials"
import type { AdsConversionOrderStatus } from "@chatbotx.io/database/schema"
import type { OrderModel } from "@chatbotx.io/database/types"
import type { OrderStatusEventType } from "@chatbotx.io/events"

export const ORDER_STATUS_EVENTS: Record<OrderStatus, OrderStatusEventType> = {
  pending: "newOrder",
  accepted: "orderAccepted",
  shipped: "orderShipped",
  concluded: "orderConcluded",
  cancelled: "orderCancelled",
}

/**
 * The order events (the conversion rules' `orderStatus` vocabulary) a write of an
 * order makes happen, mirroring what the order announces to its triggers and webhooks:
 * a placed order is `newOrder` (an online order still awaiting its payment is only
 * `orderUnpaid`), a move is its status event plus `orderPaid` / `orderRefunded` when it
 * paid or refunded, and an online order that was never paid announces nothing.
 */
export const conversionEventsOf = (input: {
  order: OrderModel
  from: OrderStatus | null
  paid?: boolean
  refunded?: boolean
}): AdsConversionOrderStatus[] => {
  const { order } = input
  if (input.from === null) {
    return isAwaitingOnlinePayment(order) ? ["orderUnpaid"] : ["newOrder"]
  }
  if (isOnlinePaymentMethod(order.paymentMethod) && !order.paidAt) {
    return []
  }
  return [
    ORDER_STATUS_EVENTS[order.status],
    ...(input.paid ? (["orderPaid"] as const) : []),
    ...(input.refunded ? (["orderRefunded"] as const) : []),
  ]
}

/**
 * The `silentlySyncedAt` a write of a mirrored order stores: a history sync that
 * wrote a creation, a move or a payment sets it; the first live write clears it; any
 * other write leaves it as it was.
 */
export const silentMarkerAfter = (input: {
  announce: boolean
  held: Date | null
  wrote: boolean
  now: Date
}): Date | null => {
  if (input.announce) {
    return null
  }
  return input.wrote ? (input.held ?? input.now) : input.held
}

/** What a mirrored order announces when it is new to the live feed: its placement, its current status and its payment. */
export const mirroredPlacementEvents = (
  order: OrderModel,
): AdsConversionOrderStatus[] => [
  ...conversionEventsOf({ order: { ...order, status: "pending" }, from: null }),
  ...(order.status === "pending"
    ? []
    : conversionEventsOf({ order, from: "pending" })),
  ...(order.paymentStatus === "paid" ? (["orderPaid"] as const) : []),
]

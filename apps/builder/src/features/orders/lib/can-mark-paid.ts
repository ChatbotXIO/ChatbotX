import {
  isExternalStoreSource,
  isManuallySettledPaymentMethod,
  type OrderSource,
  type OrderStatus,
  type PaymentMethod,
} from "@chatbotx.io/database/partials"

/**
 * Whether "Mark as paid" is offered: a confirmed, unpaid cash or bank transfer
 * order of this store. The same rule `orderService.markPaid` enforces.
 */
export const canMarkOrderPaid = (order: {
  source: OrderSource
  status: OrderStatus
  paymentMethod: PaymentMethod
  paymentStatus: string
}): boolean =>
  !isExternalStoreSource(order.source) &&
  isManuallySettledPaymentMethod(order.paymentMethod) &&
  order.paymentStatus === "unpaid" &&
  order.status !== "pending" &&
  order.status !== "cancelled"

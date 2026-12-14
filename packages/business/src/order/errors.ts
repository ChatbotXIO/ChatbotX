import type { OrderStatus } from "@chatbotx.io/database/partials"
import { ChatbotXException } from "../errors"

export const orderEmptyException = () =>
  new ChatbotXException("An order needs at least one item.", "orderEmpty")

export const orderingUnavailableException = () =>
  new ChatbotXException(
    "The store is not taking orders right now.",
    "orderingUnavailable",
  )

export const orderProductUnavailableException = (detail: string) =>
  new ChatbotXException(detail, "orderProductUnavailable")

export const orderOutOfStockException = (productName: string) => {
  const error = new ChatbotXException(
    `Not enough stock for "${productName}".`,
    "orderOutOfStock",
  )
  error.data = { productName }
  return error
}

export const orderBelowMinimumException = (minimum: number) => {
  const error = new ChatbotXException(
    `The order total is below the store minimum of ${minimum}.`,
    "orderBelowMinimum",
  )
  error.data = { minimum }
  return error
}

export const orderInvalidStatusTransitionException = (
  from: OrderStatus,
  to: OrderStatus,
) => {
  const error = new ChatbotXException(
    `An order that is ${from} cannot become ${to}.`,
    "orderInvalidStatusTransition",
    409,
  )
  error.data = { from, to }
  return error
}

export const orderBelowVendorMinimumException = (
  vendorName: string,
  minimum: number,
) => {
  const error = new ChatbotXException(
    `The items from "${vendorName}" are below its minimum order of ${minimum}.`,
    "orderBelowVendorMinimum",
  )
  error.data = { vendorName, minimum }
  return error
}

/** An online order is accepted only once its payment came in. */
export const orderAwaitingPaymentException = () =>
  new ChatbotXException(
    "The order is waiting for its online payment.",
    "orderAwaitingPayment",
    409,
  )

/** The payment could not be sent back, so the order stays as it was. */
export const orderRefundFailedException = (provider: string) => {
  const error = new ChatbotXException(
    `${provider} could not refund the payment, so the order was not cancelled. Try again in a moment.`,
    "orderRefundFailed",
    502,
  )
  error.data = { provider }
  return error
}

/** Paid, but the provider has not settled it yet: nothing to refund yet. */
export const orderPaymentProcessingException = () =>
  new ChatbotXException(
    "A payment for this order is still being processed. Try again later.",
    "orderPaymentProcessing",
    409,
  )

/** The provider's page sends the customer back to their own order. */
export const orderPaymentContactRequiredException = () =>
  new ChatbotXException(
    "An order paid online needs a contact (the customer).",
    "orderPaymentContactRequired",
  )

/** Only a pending online order still waiting for its money can be paid. */
export const orderPaymentNotOpenException = (reason: string) => {
  const error = new ChatbotXException(
    "This order cannot be paid online now.",
    "orderPaymentNotOpen",
    409,
  )
  error.data = { reason }
  return error
}

/** Deleting a paid online order would keep the money without an order. */
export const orderPaidOnlineException = () =>
  new ChatbotXException(
    "This order was paid online. Cancel it first: cancelling refunds the payment.",
    "orderPaidOnline",
    409,
  )

export const orderShippingTypeUnavailableException = (shippingType: string) => {
  const error = new ChatbotXException(
    `The store does not offer ${shippingType}.`,
    "orderShippingTypeUnavailable",
  )
  error.data = { shippingType }
  return error
}

/** A member's order is confirmed only with a phone the customer can be reached on. */
export const orderPhoneRequiredException = () =>
  new ChatbotXException(
    "The order has no customer phone number; add one before confirming it.",
    "orderPhoneRequired",
  )

/** Prices, delivery cost, discounts and payment are typed in only for an order a member or an API caller places. */
export const orderManualFieldsNotAllowedException = () =>
  new ChatbotXException(
    "A web shop order takes its prices, delivery cost and payment from the store.",
    "orderManualFieldsNotAllowed",
  )

/** A typed discount cannot take the goods below zero. */
export const orderDiscountTooLargeException = () =>
  new ChatbotXException(
    "The discount is larger than the order's goods.",
    "orderDiscountTooLarge",
  )

/** Only cash on delivery and bank transfer are marked paid by hand; an online payment settles itself. */
export const orderPaymentNotManualException = () =>
  new ChatbotXException(
    "This order is paid online; its payment is recorded when it comes in.",
    "orderPaymentNotManual",
    409,
  )

/** Money is taken for an order the store has confirmed: a pending order is confirmed first. */
export const orderNotConfirmedException = () =>
  new ChatbotXException(
    "Confirm the order before marking it paid.",
    "orderNotConfirmed",
    409,
  )

export const orderAlreadyPaidException = () =>
  new ChatbotXException("The order is already paid.", "orderAlreadyPaid", 409)

/** A completed or cancelled order keeps the customer details it was closed with. */
export const orderNotEditableException = () =>
  new ChatbotXException(
    "A completed or cancelled order can no longer be edited.",
    "orderNotEditable",
    409,
  )

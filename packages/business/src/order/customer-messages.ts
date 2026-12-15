import type {
  EcommerceSettings,
  OrderMessageField,
  OrderShippingAddress,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from "@chatbotx.io/database/partials"
import { formatMoney } from "@chatbotx.io/utils/money"
import {
  CUSTOMER_MESSAGE_LANGUAGES,
  CUSTOMER_MESSAGE_STRINGS,
  type CustomerMessageLanguage,
} from "./customer-message-strings"

/**
 * The texts the bot sends a customer about their order, as the spec shows
 * them: a confirmation when it is placed, and a note each time its status
 * changes — in the workspace language (`customer-message-strings.ts`).
 */
const STRINGS = CUSTOMER_MESSAGE_STRINGS

export type { CustomerMessageLanguage } from "./customer-message-strings"

const isCustomerMessageLanguage = (
  language: string,
): language is CustomerMessageLanguage =>
  (CUSTOMER_MESSAGE_LANGUAGES as readonly string[]).includes(language)

/** A workspace language the messages are not written in reads as English. */
export const customerMessageLanguage = (
  language: string | null | undefined,
): CustomerMessageLanguage =>
  language && isCustomerMessageLanguage(language) ? language : "en"

/** Every store text in one language, e.g. a collection card's buttons. */
export const customerMessageStrings = (language: CustomerMessageLanguage) =>
  STRINGS[language]

export type CustomerOrderSummary = {
  number: number
  status: OrderStatus
  currency: string
  subtotal: number
  discountTotal: number
  shippingTotal: number
  serviceFeeTotal: number
  taxTotal: number
  couponDiscount: number
  discountCode: string | null
  total: number
  customerName: string | null
  customerEmail: string | null
  customerPhone: string | null
  shippingType: "delivery" | "pickup" | null
  shippingAddress: OrderShippingAddress | null
  paymentMethod: PaymentMethod
  paymentStatus: PaymentStatus
  createdAt: Date
  items: Array<{ name: string; variantLabel: string | null; quantity: number }>
}

/** How the customer pays, as the store's messages name it. */
export const paymentMethodLabel = (
  method: PaymentMethod,
  language: CustomerMessageLanguage,
): string => {
  const strings = STRINGS[language]
  switch (method) {
    case "stripe":
      return strings.card
    case "paypal":
      return "PayPal"
    case "bankTransfer":
      return strings.bankTransfer
    default:
      return strings.cod
  }
}

/** "Card (Paid)" once an online payment came in; the method alone otherwise. */
const paymentLine = (
  order: Pick<CustomerOrderSummary, "paymentMethod" | "paymentStatus">,
  language: CustomerMessageLanguage,
) => {
  const label = paymentMethodLabel(order.paymentMethod, language)
  return order.paymentStatus === "paid"
    ? `${label} (${STRINGS[language].paid})`
    : label
}

export type OrderMessageContext = MessageContext

type MessageContext = {
  language: CustomerMessageLanguage
  payments: EcommerceSettings["payments"]
  storeAddress: string | null
  timeZone: string
}

const money = (
  amount: number,
  order: { currency: string },
  context: Pick<MessageContext, "payments">,
) => {
  const isStoreCurrency =
    order.currency.toUpperCase() === context.payments.currency
  return formatMoney(amount, {
    currency: order.currency,
    symbol: isStoreCurrency ? context.payments.currencySymbol : null,
    position: isStoreCurrency ? context.payments.currencyPosition : "left",
  })
}

const formatAddress = (
  order: CustomerOrderSummary,
  context: MessageContext,
): string => {
  const strings = STRINGS[context.language]
  if (order.shippingType === "pickup") {
    return [strings.pickup, context.storeAddress].filter(Boolean).join(": ")
  }
  const address = order.shippingAddress
  return [
    address?.country,
    address?.state,
    address?.city,
    address?.line1,
    address?.line2,
  ]
    .filter(Boolean)
    .join(", ")
}

const formatDate = (date: Date, context: MessageContext): string => {
  // English reads day-first, as the spec shows ("21 April 26 09:48").
  const formatted = new Intl.DateTimeFormat(
    context.language === "en" ? "en-GB" : context.language,
    {
      timeZone: context.timeZone,
      day: "numeric",
      month: "long",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "shortOffset",
    },
  ).format(date)
  return formatted
}

/** Sent once, when the order is placed. */
export const buildOrderConfirmationText = (
  order: CustomerOrderSummary,
  context: MessageContext,
): string => {
  const strings = STRINGS[context.language]
  const otherFees = order.serviceFeeTotal + order.taxTotal
  const lines = [
    strings.thanks(order.customerName ?? ""),
    "",
    `--- #${order.number} ---`,
    "",
    `${strings.name}: ${order.customerName ?? ""}`,
    `${strings.email}: ${order.customerEmail ?? ""}`,
    `${strings.phone}: ${order.customerPhone ?? ""}`,
    "",
    `${strings.address}: ${formatAddress(order, context)}`,
    "",
    `${strings.date}: ${formatDate(order.createdAt, context)}`,
    "",
    `${strings.payment}: ${paymentLine(order, context.language)}`,
    "",
    `${strings.total}: ${money(order.total, order, context)}`,
    `${strings.subtotal}: ${money(order.subtotal, order, context)}`,
    ...(order.discountTotal > 0
      ? [`${strings.discount}: ${money(-order.discountTotal, order, context)}`]
      : []),
    `${strings.delivery}: ${money(order.shippingTotal, order, context)}`,
    ...(otherFees > 0
      ? [`${strings.otherFees}: ${money(otherFees, order, context)}`]
      : []),
    ...(order.couponDiscount > 0
      ? [
          `${strings.coupon(order.discountCode ?? "")}: ${money(-order.couponDiscount, order, context)}`,
        ]
      : []),
    "",
    `${strings.items}:`,
    ...order.items.map(
      (item) =>
        `${item.quantity} X ${item.name}${item.variantLabel ? ` (${item.variantLabel})` : ""}`,
    ),
  ]
  return lines.join("\n")
}

/**
 * The order as a channel's native receipt card (Messenger's receipt template
 * shows it as "Order confirmation"), kept on the outgoing message as
 * `contentAttributes.orderReceipt`. A channel without such a card sends the
 * message's text instead. Amounts are in major units, as the order stores them.
 */
export type OrderReceiptAttributes = {
  orderNumber: string
  recipientName: string
  currency: string
  /** "Paid (Bank transfer)", or the method alone while unpaid. */
  paymentMethod: string
  /** Unix seconds the order was placed. */
  placedAt: number
  address: {
    street1: string
    street2: string | null
    city: string
    state: string
    postalCode: string
    country: string
  } | null
  elements: Array<{
    title: string
    subtitle: string | null
    quantity: number
    price: number
    imageUrl: string | null
  }>
  summary: {
    subtotal: number
    shippingCost: number
    totalTax: number
    totalCost: number
  }
  adjustments: Array<{ name: string; amount: number }>
}

/** "Paid (Bank transfer)" once paid, as the receipt card's payment line reads; the method alone before. */
export const receiptPaymentLine = (
  order: Pick<CustomerOrderSummary, "paymentMethod" | "paymentStatus">,
  language: CustomerMessageLanguage,
) => {
  const label = paymentMethodLabel(order.paymentMethod, language)
  return order.paymentStatus === "paid"
    ? `${STRINGS[language].paid} (${label})`
    : label
}

/**
 * A receipt card shows a street address only when every part a card needs is
 * known (Messenger refuses one missing its city, state, postal code or country).
 */
const receiptAddress = (
  order: Pick<CustomerOrderSummary, "shippingType" | "shippingAddress">,
): OrderReceiptAttributes["address"] => {
  const address = order.shippingAddress
  if (
    order.shippingType !== "delivery" ||
    !(
      address?.line1 &&
      address.city &&
      address.state &&
      address.zip &&
      address.country
    )
  ) {
    return null
  }
  return {
    street1: address.line1,
    street2: address.line2 ?? null,
    city: address.city,
    state: address.state,
    postalCode: address.zip,
    country: address.country,
  }
}

/** The order confirmation as a receipt card, for a channel that has one. */
export const buildOrderReceipt = (
  order: Omit<CustomerOrderSummary, "items"> & {
    items: Array<{
      name: string
      variantLabel: string | null
      quantity: number
      unitPrice: number
      imageUrl: string | null
    }>
  },
  context: Pick<MessageContext, "language">,
): OrderReceiptAttributes => {
  const strings = STRINGS[context.language]
  const adjustments = [
    ...(order.discountTotal > 0
      ? [{ name: strings.discount, amount: order.discountTotal }]
      : []),
    ...(order.couponDiscount > 0
      ? [
          {
            name: order.discountCode
              ? strings.coupon(order.discountCode)
              : strings.discount,
            amount: order.couponDiscount,
          },
        ]
      : []),
  ]
  return {
    orderNumber: String(order.number),
    recipientName: order.customerName?.trim() || `#${order.number}`,
    currency: order.currency.toUpperCase(),
    paymentMethod: receiptPaymentLine(order, context.language),
    placedAt: Math.floor(order.createdAt.getTime() / 1000),
    address: receiptAddress(order),
    elements: order.items.map((item) => ({
      title: item.name,
      subtitle: item.variantLabel,
      quantity: item.quantity,
      price: item.unitPrice,
      imageUrl: item.imageUrl,
    })),
    summary: {
      subtotal: order.subtotal,
      shippingCost: order.shippingTotal,
      totalTax: order.taxTotal + order.serviceFeeTotal,
      totalCost: order.total,
    },
    adjustments,
  }
}

/**
 * Sent when the status changes. A message the member typed in the status
 * dialog rides along in the same text.
 */
export const buildOrderStatusText = (
  input: {
    status: OrderStatus
    message?: string | null
    /** The online payment went back to the customer with this move. */
    refunded?: boolean
    /** The order was cancelled because its online payment never came. */
    paymentExpired?: boolean
  },
  context: Pick<MessageContext, "language">,
): string => {
  const strings = STRINGS[context.language]
  return [
    strings.statusUpdated,
    "",
    `${strings.status}: ${strings.statuses[input.status]}`,
    ...(input.paymentExpired ? ["", strings.paymentExpired] : []),
    ...(input.refunded ? ["", strings.refunded] : []),
    ...(input.message ? ["", input.message] : []),
  ].join("\n")
}

export type CartSummary = {
  itemCount: number
  currency: string
  subtotal: number
  discountTotal: number
  shippingTotal: number
  serviceFeeTotal: number
  taxTotal: number
  total: number
  /** The code applied to the cart and what it takes off. */
  discount: { code: string; amount: number } | null
  /** Items the customer sent that this store does not sell. */
  skipped: number
}

/**
 * The bot's reply to a cart sent from a chat catalog, above its CHECK OUT
 * button: what is in it and what it costs.
 */
export const buildCartSummaryText = (
  cart: CartSummary,
  context: Pick<MessageContext, "language" | "payments">,
): string => {
  const strings = STRINGS[context.language]
  const otherFees = cart.serviceFeeTotal + cart.taxTotal
  return [
    `${strings.numberOfItems}: ${cart.itemCount}`,
    `${strings.subtotal}: ${money(cart.subtotal, cart, context)}`,
    ...(cart.discountTotal > 0
      ? [`${strings.discount}: ${money(-cart.discountTotal, cart, context)}`]
      : []),
    `${strings.delivery}: ${money(cart.shippingTotal, cart, context)}`,
    `${strings.otherFees}: ${money(otherFees, cart, context)}`,
    ...(cart.discount
      ? [
          `${strings.coupon(cart.discount.code)}: ${money(-cart.discount.amount, cart, context)}`,
        ]
      : []),
    `${strings.total}: ${money(cart.total, cart, context)}`,
    ...(cart.skipped > 0 ? ["", strings.skippedItems(cart.skipped)] : []),
  ].join("\n")
}

export const checkoutButtonLabel = (language: CustomerMessageLanguage) =>
  STRINGS[language].checkOut

/**
 * Every order detail a confirmation template variable can carry
 * (`orderMessageFields`), as the customer reads it: money in the store's
 * format, the date in the workspace time zone, labels in the store language.
 */
export const buildOrderMessageValues = (
  order: CustomerOrderSummary,
  context: MessageContext,
): Record<OrderMessageField, string> => {
  const strings = STRINGS[context.language]
  return {
    orderNumber: String(order.number),
    customerName: order.customerName ?? "",
    customerPhone: order.customerPhone ?? "",
    total: money(order.total, order, context),
    itemCount: String(
      order.items.reduce((count, item) => count + item.quantity, 0),
    ),
    itemsSummary: order.items
      .map((item) => {
        const name = item.variantLabel
          ? `${item.name} (${item.variantLabel})`
          : item.name
        return `${name} x${item.quantity}`
      })
      .join(", "),
    paymentMethod: paymentMethodLabel(order.paymentMethod, context.language),
    paymentStatus:
      order.paymentStatus === "paid" ? strings.paid : strings.unpaid,
    shippingAddress: formatAddress(order, context),
    orderDate: formatDate(order.createdAt, context),
  }
}

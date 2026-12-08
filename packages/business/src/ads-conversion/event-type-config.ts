import type {
  AdsConversionEventType,
  AdsConversionOrderStatus,
  AdsConversionRuleValueSource,
} from "@chatbotx.io/database/schema"
import type { MetaCapiEventName } from "@chatbotx.io/utils/meta-capi"

type AdsConversionEventTypeConfig = {
  /** i18n key of the seller-facing label; the label itself is never stored. */
  labelKey: string
  /** Meta business-messaging event name sent for this internal event type. */
  metaEventName: MetaCapiEventName
  /** Where a rule of this event may take its value from. */
  allowedValueSources: readonly AdsConversionRuleValueSource[]
  /** A rule of this event must resolve to a value and a currency. */
  requiresValue: boolean
}

/**
 * The single source for everything that depends on the internal event type:
 * Meta event name (Auto send worker, WhatsApp client), label, and the value
 * rules shared by Zod, the service and the DB CHECKs. Internal values stay
 * platform-neutral; Meta names are only read here.
 */
export const adsConversionEventTypeConfig = {
  lead: {
    labelKey: "conversions.eventTypes.lead",
    metaEventName: "LeadSubmitted",
    allowedValueSources: ["none"],
    requiresValue: false,
  },
  purchase: {
    labelKey: "conversions.eventTypes.purchase",
    metaEventName: "Purchase",
    allowedValueSources: ["fixed", "orderTotal"],
    requiresValue: true,
  },
  orderCreated: {
    labelKey: "conversions.eventTypes.orderCreated",
    metaEventName: "OrderCreated",
    allowedValueSources: ["none", "orderTotal"],
    requiresValue: false,
  },
  orderShipped: {
    labelKey: "conversions.eventTypes.orderShipped",
    metaEventName: "OrderShipped",
    allowedValueSources: ["none", "orderTotal"],
    requiresValue: false,
  },
  orderDelivered: {
    labelKey: "conversions.eventTypes.orderDelivered",
    metaEventName: "OrderDelivered",
    allowedValueSources: ["none", "orderTotal"],
    requiresValue: false,
  },
  orderCanceled: {
    labelKey: "conversions.eventTypes.orderCanceled",
    metaEventName: "OrderCanceled",
    allowedValueSources: ["none", "orderTotal"],
    requiresValue: false,
  },
  orderReturned: {
    labelKey: "conversions.eventTypes.orderReturned",
    metaEventName: "OrderReturned",
    allowedValueSources: ["none", "orderTotal"],
    requiresValue: false,
  },
} as const satisfies Record<
  AdsConversionEventType,
  AdsConversionEventTypeConfig
>

/**
 * The event an order-status rule defaults to; `null` means the seller picks
 * (Smax TO SHIP has no natural Meta event). Both creation states default to
 * OrderCreated.
 */
export const defaultEventTypeByOrderStatus = {
  newOrder: "orderCreated",
  orderUnpaid: "orderCreated",
  orderAccepted: null,
  orderShipped: "orderShipped",
  orderConcluded: "orderDelivered",
  orderCancelled: "orderCanceled",
  orderRefunded: "orderReturned",
  orderPaid: "purchase",
} as const satisfies Record<
  AdsConversionOrderStatus,
  AdsConversionEventType | null
>

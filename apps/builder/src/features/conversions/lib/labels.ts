import type {
  ConversionMatchedAs,
  ConversionSource,
} from "@chatbotx.io/database/partials"

/** Event names an Overview row can carry: the seven Auto send events and the two free ones. */
export const eventLabelKey: Record<string, string> = {
  lead: "metaConversions.fields.eventType.lead",
  purchase: "metaConversions.fields.eventType.purchase",
  orderCreated: "metaConversions.fields.eventType.orderCreated",
  orderShipped: "metaConversions.fields.eventType.orderShipped",
  orderDelivered: "metaConversions.fields.eventType.orderDelivered",
  orderCanceled: "metaConversions.fields.eventType.orderCanceled",
  orderReturned: "metaConversions.fields.eventType.orderReturned",
  custom: "conversions.event.custom",
  googleConversion: "conversions.event.googleConversion",
  tiktokEvent: "conversions.event.tiktokEvent",
}

/** What the event's customer was matched by, in the detail's "Matched by" row. */
export const matchedByLabelKey = {
  chat: "conversions.events.detail.matchedByChat",
  inStore: "conversions.events.detail.matchedByInStore",
} as const satisfies Record<ConversionMatchedAs, string>

export const sourceLabelKey = {
  autoSend: "conversions.autoSend.title",
  flow: "conversions.source.flow",
  trigger: "conversions.source.trigger",
  manual: "conversions.source.manual",
  import: "actions.import",
  api: "conversions.source.api",
  offline: "conversions.source.offline",
  platformAutomatic: "conversions.source.platformAutomatic",
} as const satisfies Record<ConversionSource, string>

/** The platform filter's choices; `all` is no filter. Shared by Overview and Events. */
export const platformLabelKey = {
  all: "conversions.overview.filters.platformAll",
  meta: "conversions.overview.filters.platformMeta",
  google: "conversions.kind.google",
  tiktok: "conversions.overview.filters.platformTiktok",
} as const

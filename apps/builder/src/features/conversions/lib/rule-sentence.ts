import type {
  AdsConversionRuleResource,
  AnyAdsConversionRuleTriggerType,
} from "@chatbotx.io/business/ads-conversion/schema"
import type { OrderSource } from "@chatbotx.io/database/partials"
import { metaCapiValueSchema } from "@chatbotx.io/utils/meta-capi"
import type { useFormatter, useTranslations } from "next-intl"
import { eventLabelKey } from "./labels"

type Translator = ReturnType<typeof useTranslations>
type Formatter = ReturnType<typeof useFormatter>

/** What a rule needs to be read as a sentence; a stored rule and a suggestion both fit. */
export type RuleDescription = Pick<
  AdsConversionRuleResource,
  "eventType" | "trigger" | "valueSource" | "value" | "currency"
> &
  Partial<Pick<AdsConversionRuleResource, "audience">>

export type OrderStatus = Extract<
  RuleDescription["trigger"],
  { type: "orderStatus" }
>["statuses"][number]

const orderStatusLabelKey = {
  newOrder: "conversions.rule.orderStatus.newOrder",
  orderUnpaid: "conversions.rule.orderStatus.orderUnpaid",
  orderAccepted: "conversions.rule.orderStatus.orderAccepted",
  orderShipped: "conversions.rule.orderStatus.orderShipped",
  orderConcluded: "conversions.rule.orderStatus.orderConcluded",
  orderCancelled: "conversions.rule.orderStatus.orderCancelled",
  orderRefunded: "conversions.rule.orderStatus.orderRefunded",
  orderPaid: "conversions.rule.orderStatus.orderPaid",
} as const satisfies Record<OrderStatus, string>

/** The same statuses as a list of choices: capitalised, where `orderStatusLabelKey` reads inside a sentence. */
export const orderStatusOptionLabelKey = {
  newOrder: "conversions.rule.orderStatusOptions.newOrder",
  orderUnpaid: "orders.paymentStatuses.unpaid",
  orderAccepted: "orders.statuses.accepted",
  orderShipped: "orders.statuses.shipped",
  orderConcluded: "orders.statuses.concluded",
  orderCancelled: "orders.statuses.cancelled",
  orderRefunded: "orders.paymentStatuses.refunded",
  orderPaid: "orders.paymentStatuses.paid",
} as const satisfies Record<OrderStatus, string>

export const orderSourceLabelKey = {
  webshop: "conversions.rule.orderSourceWebshop",
  api: "fields.api.label",
  manual: "fields.inbox.label",
  shopify: "ecommerceSettings.tabs.shopify",
  woocommerce: "ecommerceSettings.tabs.woocommerce",
} as const satisfies Record<OrderSource, string>

export const contactInfoLabelKey = {
  phone: "conversions.rule.contactInfo.phone",
  email: "conversions.rule.contactInfo.email",
} as const

/** The contact details as a list of choices: capitalised, where `contactInfoLabelKey` reads inside a sentence. */
export const contactInfoOptionLabelKey = {
  phone: "fields.phoneNumber.label",
  email: "fields.email.label",
} as const satisfies Record<keyof typeof contactInfoLabelKey, string>

const occurrenceWhenKey = {
  tagApplied: "conversions.rule.when.tagApplied",
  keywordMatched: "conversions.rule.when.keywordMatched",
  templateSent: "conversions.rule.when.templateSent",
} as const satisfies Record<
  Exclude<
    RuleDescription["trigger"]["type"],
    "orderStatus" | "contactInfoProvided" | "contactReplied"
  >,
  string
>

/** The four triggers that fire once per occurrence (and so carry a frequency); order and contact-info rules do not. */
const OCCURRENCE_TRIGGER_TYPES: ReadonlySet<AnyAdsConversionRuleTriggerType> =
  new Set(["templateSent", "tagApplied", "keywordMatched", "contactReplied"])

export const hasFrequency = (trigger: RuleDescription["trigger"]): boolean =>
  OCCURRENCE_TRIGGER_TYPES.has(trigger.type)

/** The rule a suggestion creates: a frequency only where the trigger has one. */
export const ruleOf = (
  suggestion: RuleDescription & Pick<AdsConversionRuleResource, "frequency">,
) => ({
  eventType: suggestion.eventType,
  trigger: suggestion.trigger,
  valueSource: suggestion.valueSource,
  value: suggestion.value,
  currency: suggestion.currency,
  audience: suggestion.audience,
  ...(hasFrequency(suggestion.trigger)
    ? { frequency: suggestion.frequency }
    : {}),
})

/** A key that tells two suggestions apart: what they send, when, and the value they carry. */
export const suggestionKey = (
  suggestion: RuleDescription & Pick<AdsConversionRuleResource, "frequency">,
): string =>
  JSON.stringify([
    suggestion.eventType,
    suggestion.trigger,
    suggestion.valueSource,
    suggestion.value,
    suggestion.currency,
    suggestion.frequency,
    suggestion.audience,
  ])

function describeWhen(
  t: Translator,
  format: Formatter,
  trigger: RuleDescription["trigger"],
): string {
  if (trigger.type === "orderStatus") {
    return t("conversions.rule.when.orderStatus", {
      statuses: format.list(
        trigger.statuses.map((status) => t(orderStatusLabelKey[status])),
        { type: "disjunction" },
      ),
    })
  }
  if (trigger.type === "contactInfoProvided") {
    return t("conversions.rule.when.contactInfo", {
      fields: format.list(
        trigger.fields.map((field) => t(contactInfoLabelKey[field])),
        { type: "disjunction" },
      ),
    })
  }
  if (trigger.type === "contactReplied") {
    return t(
      trigger.firstReplyOnly
        ? "conversions.rule.when.firstReply"
        : "conversions.rule.when.anyReply",
    )
  }
  return t(occurrenceWhenKey[trigger.type])
}

/** "When an order becomes paid → send Purchase (order total)": one line a seller can read. */
export function describeRule(
  t: Translator,
  format: Formatter,
  rule: RuleDescription,
): string {
  const eventKey = eventLabelKey[rule.eventType]
  const event = eventKey ? t(eventKey) : rule.eventType
  const sentence = t("conversions.rule.sentence", {
    when: describeWhen(t, format, rule.trigger),
    event,
  })
  return [
    sentence,
    describeValue(t, format, rule),
    describeOrderSources(t, format, rule.trigger),
    // Ad customers are the default audience, so only the wider one is named.
    rule.audience === "everyone"
      ? t("conversions.autoSend.everyCustomer")
      : null,
  ]
    .filter(Boolean)
    .join(" · ")
}

/** "Inbox orders" for an order rule narrowed to some sources; nothing for every source. */
function describeOrderSources(
  t: Translator,
  format: Formatter,
  trigger: RuleDescription["trigger"],
): string | null {
  if (trigger.type !== "orderStatus" || !trigger.sources?.length) {
    return null
  }
  return t("conversions.rule.ordersFrom", {
    sources: format.list(
      trigger.sources.map((source) => t(orderSourceLabelKey[source])),
      { type: "conjunction" },
    ),
  })
}

function describeValue(
  t: Translator,
  format: Formatter,
  rule: RuleDescription,
): string | null {
  if (rule.valueSource === "orderTotal") {
    return t("conversions.rule.valueOrderTotal")
  }
  // A half-typed or invalid amount is never shown as money in the preview.
  if (
    rule.valueSource === "fixed" &&
    rule.currency &&
    metaCapiValueSchema.safeParse(rule.value).success
  ) {
    return format.number(Number(rule.value), {
      style: "currency",
      currency: rule.currency,
    })
  }
  return null
}

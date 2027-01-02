import type { ConversionDestinationRef } from "@chatbotx.io/business"
import {
  adsConversionEventTypeConfig,
  defaultEventTypeByOrderStatus,
} from "@chatbotx.io/business/ads-conversion/event-type-config"
import type {
  AdsConversionRuleResource,
  AnyAdsConversionRuleTrigger,
  AnyAdsConversionRuleTriggerType,
} from "@chatbotx.io/business/ads-conversion/schema"
import { metaCapiValueSchema } from "@chatbotx.io/utils/meta-capi"
import type { z } from "zod"
import type {
  batchCreateAdsConversionRulesPublicRequest,
  updateAdsConversionRulePublicRequest,
} from "@/features/ads/schema/public"
import { REPORTABLE_EVENTS, type ReportableEvent } from "./event-filters"
import { hasFrequency, type OrderStatus } from "./rule-sentence"

/** A rule as the dialogs hold it: what the private and public routes return (no workspace id). */
export type RuleItem = Omit<AdsConversionRuleResource, "workspaceId">

/** A rule as the list returns it: with the destination it reports to, named. */
export type RuleListItem = RuleItem & {
  destination: ConversionDestinationRef | null
}

type RuleEventType = AdsConversionRuleResource["eventType"]
type RuleValueSource = AdsConversionRuleResource["valueSource"]
type RuleFrequency = AdsConversionRuleResource["frequency"]
type RuleAudience = AdsConversionRuleResource["audience"]
type ContactInfoField = Extract<
  AnyAdsConversionRuleTrigger,
  { type: "contactInfoProvided" }
>["fields"][number]

/** The order states in the order a seller thinks of an order's life. */
export const ORDER_STATUSES = [
  "newOrder",
  "orderUnpaid",
  "orderAccepted",
  "orderShipped",
  "orderConcluded",
  "orderCancelled",
  "orderRefunded",
  "orderPaid",
] as const satisfies readonly OrderStatus[]

export const CONTACT_INFO_FIELDS = [
  "phone",
  "email",
] as const satisfies readonly ContactInfoField[]

export const RULE_TRIGGER_TYPES = [
  "orderStatus",
  "contactInfoProvided",
  "tagApplied",
  "keywordMatched",
  "contactReplied",
  "templateSent",
] as const satisfies readonly AnyAdsConversionRuleTriggerType[]

const ORDER_EVENT_TYPES = REPORTABLE_EVENTS.filter(
  (event): event is Exclude<ReportableEvent, "lead"> => event !== "lead",
)
/** Every event a rule or an import can report: the lead first, then the order events. */
export const REPORTABLE_EVENT_TYPES = ["lead", ...ORDER_EVENT_TYPES] as const
const CHAT_EVENT_TYPES = [
  "lead",
  "purchase",
] as const satisfies readonly RuleEventType[]

/** A rule as the dialog edits it: every field the server stores, as plain form values. */
export type RuleDraft = {
  trigger: AnyAdsConversionRuleTrigger
  eventType: RuleEventType
  valueSource: RuleValueSource
  /** A fixed amount; empty unless `valueSource` is `fixed`. */
  value: string
  /** The currency of a fixed amount. */
  currency: string
  frequency: RuleFrequency
  audience: RuleAudience
}

const defaultTriggerByType = {
  orderStatus: { type: "orderStatus", statuses: ["orderPaid"] },
  contactInfoProvided: { type: "contactInfoProvided", fields: ["phone"] },
  templateSent: { type: "templateSent", templateIds: [] },
  tagApplied: { type: "tagApplied", tagIds: [] },
  keywordMatched: { type: "keywordMatched", automatedResponseIds: [] },
  contactReplied: { type: "contactReplied", firstReplyOnly: false },
} satisfies Record<AnyAdsConversionRuleTriggerType, AnyAdsConversionRuleTrigger>

export const defaultTriggerOf = (
  type: AnyAdsConversionRuleTriggerType,
): AnyAdsConversionRuleTrigger => structuredClone(defaultTriggerByType[type])

/** The events a trigger can report: any order event for an order state, a lead or a purchase otherwise. */
export const eventTypesFor = (
  triggerType: AnyAdsConversionRuleTriggerType,
): readonly RuleEventType[] =>
  triggerType === "orderStatus" ? ORDER_EVENT_TYPES : CHAT_EVENT_TYPES

/**
 * Where the value can come from for this event and trigger: the event's own list
 * (the server's one source), narrowed as the server narrows it: an order total
 * needs an order trigger, a fixed amount is never made up for an order.
 */
export const valueSourcesFor = (
  eventType: RuleEventType,
  triggerType: AnyAdsConversionRuleTriggerType,
): readonly RuleValueSource[] =>
  adsConversionEventTypeConfig[eventType].allowedValueSources.filter(
    (source) =>
      triggerType === "orderStatus"
        ? source !== "fixed"
        : source !== "orderTotal",
  )

/** Brings a draft back to a combination the server accepts after one field changed. */
export function normalizeDraft(draft: RuleDraft): RuleDraft {
  const events = eventTypesFor(draft.trigger.type)
  const eventType = events.includes(draft.eventType)
    ? draft.eventType
    : (events[0] ?? "lead")
  const sources = valueSourcesFor(eventType, draft.trigger.type)
  // An order total is the natural value of an order event, so it wins over "none" when offered.
  const preferred = sources.includes("orderTotal") ? "orderTotal" : sources[0]
  const valueSource = sources.includes(draft.valueSource)
    ? draft.valueSource
    : (preferred ?? "none")
  return {
    ...draft,
    eventType,
    valueSource,
    value: valueSource === "fixed" ? draft.value : "",
    currency: valueSource === "fixed" ? draft.currency : "",
    frequency: hasFrequency(draft.trigger) ? draft.frequency : "oncePerDay",
  }
}

/** A new rule starts as "when an order is paid, send Purchase = order total". */
export const newDraft = (currency: string): RuleDraft =>
  normalizeDraft({
    trigger: defaultTriggerOf("orderStatus"),
    eventType: "purchase",
    valueSource: "orderTotal",
    value: "",
    currency,
    frequency: "oncePerDay",
    audience: "adAttributed",
  })

export const draftOf = (rule: RuleItem): RuleDraft => ({
  trigger: rule.trigger,
  eventType: rule.eventType,
  valueSource: rule.valueSource,
  value: rule.value ?? "",
  currency: rule.currency ?? "",
  frequency: rule.frequency,
  audience: rule.audience,
})

const singleOrderStatusOf = (trigger: AnyAdsConversionRuleTrigger) =>
  trigger.type === "orderStatus" && trigger.statuses.length === 1
    ? trigger.statuses[0]
    : undefined

/**
 * Choosing the order states of a rule with one state picks that state's usual
 * event; a change of anything else (the order sources) keeps the chosen one.
 */
export function withTrigger(
  draft: RuleDraft,
  trigger: AnyAdsConversionRuleTrigger,
): RuleDraft {
  const onlyStatus = singleOrderStatusOf(trigger)
  const suggested =
    onlyStatus && onlyStatus !== singleOrderStatusOf(draft.trigger)
      ? defaultEventTypeByOrderStatus[onlyStatus]
      : null
  let eventType = draft.eventType
  if (suggested) {
    eventType = suggested
  } else if (trigger.type !== draft.trigger.type) {
    // A new kind of trigger starts from the usual event of its kind.
    eventType = trigger.type === "orderStatus" ? "orderCreated" : "lead"
  }
  return normalizeDraft({ ...draft, trigger, eventType })
}

/** What is wrong with a fixed amount as typed, by the rule the server applies; null when it is fine. */
export function fixedValueIssue(
  draft: Pick<RuleDraft, "valueSource" | "value">,
): "valueMissing" | "valueInvalid" | null {
  if (draft.valueSource !== "fixed") {
    return null
  }
  if (draft.value.trim() === "") {
    return "valueMissing"
  }
  return metaCapiValueSchema.safeParse(draft.value).success
    ? null
    : "valueInvalid"
}

export type DraftIssue =
  | "triggerIncomplete"
  | "valueMissing"
  | "valueInvalid"
  | "currencyMissing"

const isTriggerComplete = (trigger: AnyAdsConversionRuleTrigger): boolean => {
  switch (trigger.type) {
    case "templateSent":
      return trigger.templateIds.length > 0
    case "tagApplied":
      return trigger.tagIds.length > 0
    case "keywordMatched":
      return trigger.automatedResponseIds.length > 0
    case "orderStatus":
      return trigger.statuses.length > 0
    case "contactInfoProvided":
      return trigger.fields.length > 0
    case "contactReplied":
      return true
    default:
      return false
  }
}

/** The first thing missing before the draft can be saved; null when it is complete. */
export function draftIssue(draft: RuleDraft): DraftIssue | null {
  if (!isTriggerComplete(draft.trigger)) {
    return "triggerIncomplete"
  }
  const valueIssue = fixedValueIssue(draft)
  if (valueIssue) {
    return valueIssue
  }
  if (draft.valueSource === "fixed" && draft.currency === "") {
    return "currencyMissing"
  }
  return null
}

type RuleFields = z.input<
  typeof batchCreateAdsConversionRulesPublicRequest
>["rule"]

/** The rule the server is asked to store; a frequency only where the trigger has one. */
export function ruleFieldsOf(draft: RuleDraft): RuleFields {
  return {
    eventType: draft.eventType,
    trigger: draft.trigger,
    valueSource: draft.valueSource,
    audience: draft.audience,
    ...(draft.valueSource === "fixed" ? { value: draft.value.trim() } : {}),
    ...(draft.valueSource === "fixed" ? { currency: draft.currency } : {}),
    ...(hasFrequency(draft.trigger) ? { frequency: draft.frequency } : {}),
  }
}

/** An edit sends every field, so a trigger or value change that drops one clears it on the server. */
export function updateFieldsOf(
  draft: RuleDraft,
): Omit<
  z.input<typeof updateAdsConversionRulePublicRequest>,
  "destinationKey"
> {
  return {
    ...ruleFieldsOf(draft),
    value: draft.valueSource === "fixed" ? draft.value.trim() : null,
    currency: draft.valueSource === "fixed" ? draft.currency : null,
  }
}

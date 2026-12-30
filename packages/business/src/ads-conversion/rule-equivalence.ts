import { type OrderSource, orderSources } from "@chatbotx.io/database/partials"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { canonicalDecimal } from "../conversions/decimal"
import {
  type AnyAdsConversionRuleTrigger,
  adsConversionRuleAnyTriggerSchema,
} from "./schema"

/** The columns two rules are compared by; the destination is compared by the caller. */
export type RuleEquivalenceInput = Pick<
  AdsConversionRuleModel,
  | "eventType"
  | "trigger"
  | "valueSource"
  | "value"
  | "currency"
  | "frequency"
  | "audience"
>

const sortedUnique = (values: readonly string[]): string[] =>
  [...new Set(values)].sort()

/**
 * The sources an order trigger is narrowed to: empty when it sends for every
 * source, however that is written (absent, empty or every source listed).
 */
const narrowedOrderSources = (
  sources: readonly OrderSource[] = [],
): string[] => {
  const unique = sortedUnique(sources)
  return unique.length === orderSources.options.length ? [] : unique
}

/**
 * Per trigger type, the part of the trigger two rules are compared by: id lists
 * as sorted sets (the order a seller ticked them in means nothing).
 */
const triggerNormalizers = {
  templateSent: (trigger) => sortedUnique(trigger.templateIds),
  tagApplied: (trigger) => sortedUnique(trigger.tagIds),
  keywordMatched: (trigger) => sortedUnique(trigger.automatedResponseIds),
  contactReplied: (trigger) => trigger.firstReplyOnly,
  orderStatus: (trigger) => [
    sortedUnique(trigger.statuses),
    narrowedOrderSources(trigger.sources),
  ],
  contactInfoProvided: (trigger) => sortedUnique(trigger.fields),
} satisfies {
  [TType in AnyAdsConversionRuleTrigger["type"]]: (
    trigger: Extract<AnyAdsConversionRuleTrigger, { type: TType }>,
  ) => unknown
}

/** `{ type, normalized parts }` of a stored trigger. */
const normalizeTrigger = (trigger: unknown): unknown => {
  const parsed = adsConversionRuleAnyTriggerSchema.parse(trigger)
  // Indexing the map by the parsed type narrows its parameter to the
  // intersection of every trigger shape; the discriminant guarantees the match.
  const normalize = triggerNormalizers[parsed.type] as (
    trigger: AnyAdsConversionRuleTrigger,
  ) => unknown
  return [parsed.type, normalize(parsed)]
}

/** What a rule fires on and the event it reports. */
const ruleTriggerKey = (rule: RuleEquivalenceInput): string =>
  JSON.stringify([rule.eventType, normalizeTrigger(rule.trigger)])

/** `trigger` apart from the order sources it is narrowed to. */
const withoutOrderSources = (
  trigger: RuleEquivalenceInput["trigger"],
): RuleEquivalenceInput["trigger"] =>
  trigger.type === "orderStatus"
    ? { type: trigger.type, statuses: trigger.statuses }
    : trigger

const orderSourcesOf = (trigger: RuleEquivalenceInput["trigger"]): string[] =>
  trigger.type === "orderStatus" ? narrowedOrderSources(trigger.sources) : []

/**
 * Two rules on one destination that can both send the same event for one
 * occurrence, which a duplicate WARNING names: the same trigger and event, and,
 * for order rules, at least one order source in common (the value they send may
 * differ).
 */
export const ruleTriggersOverlap = (
  rule: RuleEquivalenceInput,
  other: RuleEquivalenceInput,
): boolean => {
  const sources = orderSourcesOf(rule.trigger)
  const otherSources = orderSourcesOf(other.trigger)
  const shareSource =
    sources.length === 0 ||
    otherSources.length === 0 ||
    sources.some((source) => otherSources.includes(source))
  return (
    shareSource &&
    ruleTriggerKey({ ...rule, trigger: withoutOrderSources(rule.trigger) }) ===
      ruleTriggerKey({ ...other, trigger: withoutOrderSources(other.trigger) })
  )
}

/**
 * The one definition of "the same rule" on a destination: same event, same
 * normalized trigger, the same value configuration, the same frequency
 * (`oncePerDay` and `everyOccurrence` send differently) and the same audience.
 * Duplicate prevention in a batch create and the grouping of suggestions both
 * use it.
 */
export const ruleEquivalenceKey = (rule: RuleEquivalenceInput): string =>
  JSON.stringify([
    ruleTriggerKey(rule),
    rule.valueSource,
    rule.valueSource === "fixed" && rule.value !== null
      ? canonicalDecimal(rule.value)
      : null,
    rule.valueSource === "fixed"
      ? (rule.currency?.toUpperCase() ?? null)
      : null,
    rule.frequency,
    rule.audience,
  ])

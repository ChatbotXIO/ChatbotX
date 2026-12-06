import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { canonicalDecimal } from "../conversions/decimal"
import {
  type AnyAdsConversionRuleTrigger,
  adsConversionRuleAnyTriggerSchema,
} from "./schema"

/** The columns two rules are compared by; the destination is compared by the caller. */
export type RuleEquivalenceInput = Pick<
  AdsConversionRuleModel,
  "eventType" | "trigger" | "valueSource" | "value" | "currency" | "frequency"
>

const sortedUnique = (values: readonly string[]): string[] =>
  [...new Set(values)].sort()

/**
 * Per trigger type, the part of the trigger two rules are compared by: id lists
 * as sorted sets (the order a seller ticked them in means nothing).
 */
const triggerNormalizers = {
  templateSent: (trigger) => sortedUnique(trigger.templateIds),
  tagApplied: (trigger) => sortedUnique(trigger.tagIds),
  keywordMatched: (trigger) => sortedUnique(trigger.automatedResponseIds),
  contactReplied: (trigger) => trigger.firstReplyOnly,
  orderStatus: (trigger) => sortedUnique(trigger.statuses),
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

/**
 * Two rules on one destination that fire on the same thing and report the same
 * event: the key a duplicate WARNING compares (the value they send may differ).
 */
export const ruleTriggerKey = (rule: RuleEquivalenceInput): string =>
  JSON.stringify([rule.eventType, normalizeTrigger(rule.trigger)])

/**
 * The one definition of "the same rule" on a destination: same event, same
 * normalized trigger, the same value configuration and the same frequency
 * (`oncePerDay` and `everyOccurrence` send differently). Duplicate prevention in
 * a batch create and the grouping of suggestions both use it.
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
  ])

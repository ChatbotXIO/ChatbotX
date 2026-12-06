import type {
  AdsConversionEventType,
  AdsConversionRuleValueSource,
} from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { adsConversionEventTypeConfig } from "./event-type-config"
import type { AnyAdsConversionRuleTrigger } from "./schema"

export type RuleValueInput = {
  eventType: AdsConversionEventType
  triggerType: AnyAdsConversionRuleTrigger["type"]
  valueSource: AdsConversionRuleValueSource
  value: string | null
  currency: string | null
}

const ruleValueIssues = [
  "valueRequired",
  "valueSourceNotAllowed",
  "orderTotalNeedsOrderTrigger",
  "fixedNotAllowedOnOrderTrigger",
  "fixedValueMissing",
  "valueNotAllowed",
  "currencyRequired",
  "currencyNotAllowed",
] as const
export type RuleValueIssue = (typeof ruleValueIssues)[number]

/**
 * The first reason a rule's value setup is invalid, or null. The rules come
 * from `adsConversionEventTypeConfig` (event -> allowed value sources) and
 * mirror the `AdsConversionRule` CHECKs: a fixed value iff `valueSource` is
 * `fixed`, a currency iff there is a value source.
 */
export function findRuleValueIssue(
  input: RuleValueInput,
): RuleValueIssue | null {
  const config = adsConversionEventTypeConfig[input.eventType]
  const { valueSource } = input

  if (config.requiresValue && valueSource === "none") {
    return "valueRequired"
  }
  if (!config.allowedValueSources.some((source) => source === valueSource)) {
    return "valueSourceNotAllowed"
  }
  if (valueSource === "orderTotal" && input.triggerType !== "orderStatus") {
    return "orderTotalNeedsOrderTrigger"
  }
  // An order rule sends the real order value (or none), never a made-up one.
  if (valueSource === "fixed" && input.triggerType === "orderStatus") {
    return "fixedNotAllowedOnOrderTrigger"
  }
  if (valueSource === "fixed" && input.value === null) {
    return "fixedValueMissing"
  }
  if (valueSource !== "fixed" && input.value !== null) {
    return "valueNotAllowed"
  }
  if (valueSource === "none") {
    return input.currency === null ? null : "currencyNotAllowed"
  }
  return input.currency === null ? "currencyRequired" : null
}

/** The value and currency a stored event carries; both null when it carries none. */
export type RuleValueSnapshot = {
  value: string | null
  currency: string | null
}

/**
 * What a rule snapshots onto its event at evaluation time when the value does
 * not depend on the occurrence: its fixed value, or nothing. An order total is
 * resolved by the order evaluator from the order itself.
 */
export function fixedRuleValueSnapshot(
  rule: Pick<AdsConversionRuleModel, "valueSource" | "value" | "currency">,
): RuleValueSnapshot {
  return rule.valueSource === "fixed"
    ? { value: rule.value, currency: rule.currency }
    : { value: null, currency: null }
}

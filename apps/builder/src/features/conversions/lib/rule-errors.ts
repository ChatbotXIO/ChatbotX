import { adsConversionRuleErrors } from "@chatbotx.io/business/ads-conversion/errors"
import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"
import { refusalLookup } from "./refusals"

/** The refusals of saving a rule the member can act on; every other failure says to try again. */
export const ruleRefusals = [
  "ruleVersionConflict",
  "invalidRule",
  "frequencyNotSupported",
  "templateNotInDestination",
  "destinationNotFound",
] as const
export type RuleRefusal = (typeof ruleRefusals)[number]

const refusals = refusalLookup<RuleRefusal>([
  [adsConversionRuleErrors.ruleVersionConflict.code, "ruleVersionConflict"],
  [adsConversionRuleErrors.invalidRule.code, "invalidRule"],
  [adsConversionRuleErrors.frequencyNotSupported.code, "frequencyNotSupported"],
  [
    adsConversionRuleErrors.templateNotInDestination.code,
    "templateNotInDestination",
  ],
  [metaConversionsErrors.destinationNotFound.code, "destinationNotFound"],
])

export const ruleRefusalOf = refusals.of

/** What each refusal reads as: someone else saved first, or what to fix in the rule. */
export const ruleRefusalMessageKey = {
  ruleVersionConflict: "conversions.rule.errors.conflict",
  invalidRule: "conversions.rule.errors.invalidRule",
  frequencyNotSupported: "conversions.rule.errors.frequencyNotSupported",
  templateNotInDestination:
    "conversions.rule.apply.rejected.templateNotInDestination",
  destinationNotFound: "conversions.rule.apply.rejected.destinationNotFound",
} as const satisfies Record<RuleRefusal, string>

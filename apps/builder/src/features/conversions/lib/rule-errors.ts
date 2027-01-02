import { adsConversionRuleErrors } from "@chatbotx.io/business/ads-conversion/errors"
import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"

const INVALID_RULE_KEY = "conversions.rule.apply.rejected.invalidRule"
const OTHER_KEY = "conversions.rule.apply.rejected.other"

/** Value-setup issues (`findRuleValueIssue`): their code is their name. */
const valueIssueKeys = {
  valueRequired: INVALID_RULE_KEY,
  valueSourceNotAllowed: INVALID_RULE_KEY,
  orderTotalNeedsOrderTrigger: INVALID_RULE_KEY,
  fixedNotAllowedOnOrderTrigger: INVALID_RULE_KEY,
  fixedValueMissing: INVALID_RULE_KEY,
  valueNotAllowed: INVALID_RULE_KEY,
  currencyRequired: "conversions.rule.apply.rejected.currencyRequired",
  currencyNotAllowed: "conversions.rule.apply.rejected.currencyNotAllowed",
} as const

/**
 * One source of truth for every rule refusal the member can act on: the server
 * code, the refusal it stands for and its wording. `batchKey` is the wording of
 * a per-destination batch result when it differs from the dialog's.
 */
const ruleRefusalRegistry = [
  {
    code: adsConversionRuleErrors.ruleVersionConflict.code,
    refusal: "ruleVersionConflict",
    key: "conversions.rule.errors.conflict",
  },
  {
    code: adsConversionRuleErrors.invalidRule.code,
    refusal: "invalidRule",
    key: "conversions.rule.errors.invalidRule",
    batchKey: INVALID_RULE_KEY,
  },
  {
    code: adsConversionRuleErrors.frequencyNotSupported.code,
    refusal: "frequencyNotSupported",
    key: "conversions.rule.errors.frequencyNotSupported",
  },
  {
    code: adsConversionRuleErrors.audienceNotSupported.code,
    refusal: "audienceNotSupported",
    key: "conversions.rule.apply.rejected.audienceNotSupported",
  },
  {
    code: adsConversionRuleErrors.templateNotInDestination.code,
    refusal: "templateNotInDestination",
    key: "conversions.rule.apply.rejected.templateNotInDestination",
  },
  {
    code: metaConversionsErrors.destinationNotFound.code,
    refusal: "destinationNotFound",
    key: "conversions.rule.apply.rejected.destinationNotFound",
  },
  {
    code: metaConversionsErrors.destinationNotConnected.code,
    refusal: "destinationNotConnected",
    key: "conversions.rule.apply.rejected.destinationNotConnected",
  },
  {
    code: adsConversionRuleErrors.destinationFailed.code,
    refusal: "destinationFailed",
    key: OTHER_KEY,
  },
  ...Object.entries(valueIssueKeys).map(([issue, key]) => ({
    code: issue,
    refusal: issue as keyof typeof valueIssueKeys,
    key,
  })),
] satisfies { code: string; refusal: string; key: string; batchKey?: string }[]

type RegistryEntry = (typeof ruleRefusalRegistry)[number]
export type RuleRefusal = RegistryEntry["refusal"]
export const ruleRefusals = ruleRefusalRegistry.map(({ refusal }) => refusal)

const refusalByCode = new Map<string, RegistryEntry>(
  ruleRefusalRegistry.map((entry) => [entry.code, entry]),
)

export const ruleRefusalOf = (code: string): RuleRefusal | null =>
  refusalByCode.get(code)?.refusal ?? null

export const ruleRefusalMessageKey = Object.fromEntries(
  ruleRefusalRegistry.map(({ refusal, key }) => [refusal, key]),
) as Record<RuleRefusal, string>

/** The wording of one batch rejection code; a code the browser does not know reads as the generic one. */
export const batchRejectionLabelKey = (code: string | undefined): string => {
  const entry = code ? refusalByCode.get(code) : undefined
  if (!entry) {
    return OTHER_KEY
  }
  return ("batchKey" in entry && entry.batchKey) || entry.key
}

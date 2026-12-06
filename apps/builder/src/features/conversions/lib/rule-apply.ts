import type { AdsConversionRuleErrorKey } from "@chatbotx.io/business/ads-conversion/errors"
import type { z } from "zod"
import type { batchCreateAdsConversionRulesPublicResponse } from "@/features/ads/schema/public"

export type ApplyMode = "this" | "choose"

export type BatchRuleResult = z.infer<
  typeof batchCreateAdsConversionRulesPublicResponse
>["results"][number]

/** Why a destination was rejected: the codes a batch create reports per destination. */
type BatchRejectionCode =
  | "destinationNotFound"
  | "destinationNotConnected"
  | Exclude<AdsConversionRuleErrorKey, "ruleVersionConflict">

/** What the seller reads for a destination the server could not give the rule to. */
export const batchRejectionKey = {
  destinationNotFound: "conversions.rule.apply.rejected.destinationNotFound",
  destinationNotConnected:
    "conversions.rule.apply.rejected.destinationNotConnected",
  templateNotInDestination:
    "conversions.rule.apply.rejected.templateNotInDestination",
  invalidRule: "conversions.rule.apply.rejected.invalidRule",
  frequencyNotSupported: "conversions.rule.errors.frequencyNotSupported",
  destinationFailed: "conversions.rule.apply.rejected.other",
} as const satisfies Record<BatchRejectionCode, string>

const isKnownRejection = (code: string): code is BatchRejectionCode =>
  Object.hasOwn(batchRejectionKey, code)

export const batchRejectionLabelKey = (code: string): string =>
  isKnownRejection(code)
    ? batchRejectionKey[code]
    : "conversions.rule.apply.rejected.other"

/** The rows of a batch outcome, by what happened to each destination. */
export function summarizeBatch(results: readonly BatchRuleResult[]) {
  return {
    create: results.filter(
      ({ status }) => status === "wouldCreate" || status === "created",
    ),
    existing: results.filter(({ status }) => status === "alreadyExists"),
    rejected: results.filter(({ status }) => status === "rejected"),
  }
}

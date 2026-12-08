import type { z } from "zod"
import type { batchCreateAdsConversionRulesPublicResponse } from "@/features/ads/schema/public"

export type BatchRuleResult = z.infer<
  typeof batchCreateAdsConversionRulesPublicResponse
>["results"][number]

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

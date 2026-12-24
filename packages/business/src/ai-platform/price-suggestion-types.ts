import type { PlatformAiPricing } from "@chatbotx.io/database/partials"
import type { PricingBlock } from "./pricing-policy"

/** Original provider units, shown even when a per-call draft cannot use them. */
export type PlatformAiReferenceRate = {
  kind:
    | "input"
    | "output"
    | "imageInput"
    | "imageOutput"
    | "textInput"
    | "textOutput"
    | "audioInput"
    | "audioOutput"
    | "perMinute"
    | "per1MCharacters"
  microUsd: number
}

/** Reference prices only: never written to credentials by the lookup. */
export type PlatformAiPriceSuggestion = {
  model: string
  resolvedModel?: string
  blockedReason?: PricingBlock
  effectiveFrom?: string
  conditions?: ("longContext" | "flash" | "peak" | "cache")[]
  unit?: PlatformAiPricing["type"]
  pricing: PlatformAiPricing | null
  /** Context-length tiers exist; the suggestion is the base standard rate. */
  tiered: boolean
  referenceRates?: PlatformAiReferenceRate[]
}

export type PlatformAiPriceSuggestions = {
  sourceUrl: string
  sourceName: "OpenAI" | "models.dev"
  providerPricingUrl: string
  fetchedAt: string
  models: PlatformAiPriceSuggestion[]
}

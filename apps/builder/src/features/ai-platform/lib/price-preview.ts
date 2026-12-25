import type {
  PlatformAiPriceSuggestion,
  PlatformAiReferenceRate,
  PricingBlock,
} from "@chatbotx.io/business/ai-platform/client"
import type { PlatformAiPricing } from "@chatbotx.io/database/partials"
import { microToUsd, usdToMicro } from "./usd"

export const pricingBlockKeys = {
  embeddingUsage: "aiPlatform.priceSuggestions.embeddingUsage",
  imageUsage: "aiPlatform.priceSuggestions.imageUsage",
  modelReview: "aiPlatform.priceSuggestions.modelReview",
  wrongUnit: "aiPlatform.priceSuggestions.wrongUnit",
} as const satisfies Record<PricingBlock, string>

export const priceConditionKeys = {
  cache: "aiPlatform.priceSuggestions.cache",
  flash: "aiPlatform.priceSuggestions.flash",
  longContext: "aiPlatform.priceSuggestions.longContext",
  peak: "aiPlatform.priceSuggestions.peak",
} as const satisfies Record<
  NonNullable<PlatformAiPriceSuggestion["conditions"]>[number],
  string
>

export type ModelPriceDraft = {
  model: string
  embedding: boolean
  type: "token" | "perCall" | "perMinute"
  input: string
  output: string
  perCall: string
}

export type PricePreview = {
  blockedReason?: PlatformAiPriceSuggestion["blockedReason"]
  model: string
  pricing: PlatformAiPricing | null
  tiered: boolean
  status: "missing" | "changed" | "same" | "unavailable" | "manual"
  requiresUnitReview?: boolean
  selectedByDefault: boolean
  referenceRates?: PlatformAiReferenceRate[]
}

const fieldsFor = (
  pricing: PlatformAiPricing,
): { field: "input" | "output" | "perCall"; micro: number }[] => {
  switch (pricing.type) {
    case "token":
      return [
        { field: "input", micro: pricing.inputMicroUsdPer1M },
        { field: "output", micro: pricing.outputMicroUsdPer1M },
      ]
    case "embedding":
      return [{ field: "input", micro: pricing.inputMicroUsdPer1M }]
    case "perMinute":
      return [{ field: "perCall", micro: pricing.microUsdPerMinute }]
    default:
      return [{ field: "perCall", micro: pricing.microUsdPerCall }]
  }
}

export const pricePreviewFor = (
  draft: ModelPriceDraft,
  suggestion: PlatformAiPriceSuggestion | undefined,
): PricePreview => {
  const price = suggestion?.pricing
  const compatible =
    price &&
    (draft.embedding ? price.type === "embedding" : price.type !== "embedding")
  if (!(price && compatible)) {
    return {
      model: draft.model,
      pricing: null,
      blockedReason: suggestion?.blockedReason,
      tiered: false,
      status: suggestion?.referenceRates?.length ? "manual" : "unavailable",
      selectedByDefault: false,
      referenceRates: suggestion?.referenceRates,
    }
  }
  const fields = fieldsFor(price)
  const changesUnit = !draft.embedding && price.type !== draft.type
  const missing = fields.some(({ field }) => draft[field].trim() === "")
  const conflict = fields.some(
    ({ field, micro }) =>
      draft[field].trim() !== "" && usdToMicro(draft[field]) !== micro,
  )
  let status: PricePreview["status"] = "same"
  if (
    changesUnit &&
    (draft.perCall.trim() || draft.input.trim() || draft.output.trim())
  ) {
    status = "changed"
  } else if (missing || changesUnit) {
    status = "missing"
  } else if (conflict) {
    status = "changed"
  }
  const tiered = suggestion?.tiered ?? false
  return {
    model: draft.model,
    pricing: price,
    requiresUnitReview: changesUnit && status === "changed",
    referenceRates: suggestion?.referenceRates,
    tiered,
    status,
    // Partially entered prices are selected only if no existing value changes.
    selectedByDefault: !changesUnit && missing && !conflict && !tiered,
  }
}

/** Only selected, compatible prices change. Enabling/defaults stay untouched. */
export const applyPricePreviews = <T extends ModelPriceDraft>(
  rows: T[],
  previews: PricePreview[],
  selected: ReadonlySet<string>,
): T[] => {
  const byModel = new Map(previews.map((preview) => [preview.model, preview]))
  return rows.map((row) => {
    const preview = byModel.get(row.model)
    if (!(selected.has(row.model) && preview?.pricing)) {
      return row
    }
    const checked = pricePreviewFor(row, {
      model: row.model,
      pricing: preview.pricing,
      tiered: preview.tiered,
    })
    if (!checked.pricing) {
      return row
    }
    return {
      ...row,
      type:
        checked.pricing.type === "embedding" ? "token" : checked.pricing.type,
      ...Object.fromEntries(
        fieldsFor(checked.pricing).map(({ field, micro }) => [
          field,
          microToUsd(micro),
        ]),
      ),
    }
  })
}

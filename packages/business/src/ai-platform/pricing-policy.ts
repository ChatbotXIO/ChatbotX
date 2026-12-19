import type { PlatformAiPricing } from "@chatbotx.io/database/partials"
import { normalizeAIModelId } from "./provider-model-id"
import type { PlatformAiCatalogEntry } from "./types"

const TOKEN_TRANSCRIPTION = /^gpt-4o(?:-mini)?-transcribe(?:-|$)/
export type PricingBlock =
  | "imageUsage"
  | "embeddingUsage"
  | "wrongUnit"
  | "modelReview"

export function pricingBlock(
  entry: Pick<
    PlatformAiCatalogEntry,
    "provider" | "providerModel" | "capabilities"
  >,
  price: PlatformAiPricing,
  free = false,
): PricingBlock | undefined {
  const { provider, capabilities } = entry
  let id: string
  try {
    id = normalizeAIModelId(provider, entry.providerModel)
  } catch {
    return "modelReview"
  }
  if (capabilities.includes("embedding")) {
    if (price.type !== "embedding") {
      return "wrongUnit"
    }
    if (provider === "gemini" && !free && price.inputMicroUsdPer1M > 0) {
      return "embeddingUsage"
    }
    return
  }
  if (price.type === "embedding") {
    return "wrongUnit"
  }
  const transcription =
    capabilities.includes("speechToText") &&
    !capabilities.includes("textToSpeech")
  if (price.type === "perMinute") {
    return provider === "openai" && transcription && id === "gpt-transcribe"
      ? undefined
      : "wrongUnit"
  }
  if (price.type === "perCall") {
    return
  }
  if (
    provider === "openai" &&
    (capabilities.includes("textToSpeech") ||
      (transcription && !TOKEN_TRANSCRIPTION.test(id)))
  ) {
    return "wrongUnit"
  }
  if (
    provider === "gemini" &&
    (capabilities.includes("imageGenerate") ||
      capabilities.includes("imageEdit")) &&
    !free &&
    (price.inputMicroUsdPer1M || price.outputMicroUsdPer1M)
  ) {
    return "imageUsage"
  }
}

import {
  embeddingModelOf,
  type PlatformAiCapability,
  type PlatformAiPricing,
  type PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import { normalizeAIModelId } from "./provider-model-id"
import type { PlatformAiCatalogEntry } from "./types"

const TOKEN_TRANSCRIPTION = /^gpt-4o(?:-mini)?-transcribe(?:-|$)/
const families = {
  chat: "language",
  imageInput: "language",
  fileInput: "language",
  imageGenerate: "image",
  imageEdit: "image",
  speechToText: "transcription",
  textToSpeech: "speech",
  embedding: "embedding",
} as const
export function supportedCapabilities(
  provider: PlatformAiProvider,
  capabilities: readonly PlatformAiCapability[],
  providerModel?: string,
) {
  const [first] = capabilities
  if (!(first && capabilities.every((c) => families[c] === families[first]))) {
    return false
  }
  if (provider === "deepseek") {
    return capabilities.every((c) => c === "chat")
  }
  if (provider === "claude") {
    return families[first] === "language"
  }
  if (provider === "openai" && providerModel) {
    if (
      providerModel === "gpt-transcribe" ||
      TOKEN_TRANSCRIPTION.test(providerModel)
    ) {
      return first === "speechToText"
    }
    if (providerModel.startsWith("gpt-image-")) {
      return families[first] === "image"
    }
  }
  return true
}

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
  if (!supportedCapabilities(provider, capabilities, entry.providerModel)) {
    return "modelReview"
  }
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
    if (
      provider === "gemini" &&
      id !== embeddingModelOf.gemini &&
      !free &&
      price.inputMicroUsdPer1M > 0
    ) {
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

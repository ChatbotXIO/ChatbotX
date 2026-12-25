import type {
  PlatformAiCapability,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import { embeddingModelOf } from "@chatbotx.io/database/partials"

/**
 * A model the admin can add to an AI Platform provider with one click. This
 * list is the only seed of the AI Platform model list: it is defined here,
 * apart from the BYOK model lists, so the two change independently. A model
 * is never added unless an admin picks it.
 */
export type PlatformAiSuggestedModel = {
  /** Stable id: what flow steps, usage rows and prices refer to. */
  model: string
  name: string
  /** The key sent to the provider's API. */
  providerModel: string
  capabilities: PlatformAiCapability[]
  /**
   * Capabilities this model is suggested as default for: the first time it is
   * enabled it becomes that capability's default.
   */
  suggestedDefaultFor?: PlatformAiCapability[]
  /** `YYYY-MM-DD`, when the provider announced the model's retirement. */
  retiresAt?: string
}

const chatLike = ["chat", "imageInput", "fileInput"] as const

const suggest = (
  model: string,
  name: string,
  capabilities: readonly PlatformAiCapability[],
  options: {
    defaultFor?: readonly PlatformAiCapability[]
    retiresAt?: string
  } = {},
): PlatformAiSuggestedModel => ({
  model,
  name,
  providerModel: model,
  capabilities: [...capabilities],
  ...(options.defaultFor
    ? { suggestedDefaultFor: [...options.defaultFor] }
    : {}),
  ...(options.retiresAt ? { retiresAt: options.retiresAt } : {}),
})

/**
 * Per provider, in the order they are added (the first model of a capability
 * is that capability's default). Embedding models are exactly
 * `embeddingModelOf`, the model BYOK embeds AI files with, so both share one
 * `embeddingModelKey`.
 */
export const platformAiSuggestedModels: Record<
  PlatformAiProvider,
  PlatformAiSuggestedModel[]
> = {
  openai: [
    suggest("gpt-5.4-mini", "GPT-5.4 Mini", chatLike, { defaultFor: chatLike }),
    suggest("gpt-5.4", "GPT-5.4", chatLike),
    suggest("gpt-5.4-nano", "GPT-5.4 Nano", chatLike),
    suggest(
      "gpt-image-2.6-sunburst",
      "GPT Image 2.6 Sunburst",
      ["imageGenerate", "imageEdit"],
      { defaultFor: ["imageGenerate", "imageEdit"] },
    ),
    suggest("gpt-image-2.6-flare", "GPT Image 2.6 Flare", [
      "imageGenerate",
      "imageEdit",
    ]),
    suggest("gpt-transcribe", "GPT Transcribe", ["speechToText"], {
      defaultFor: ["speechToText"],
    }),
    suggest(embeddingModelOf.openai, "Text Embedding Ada 002", ["embedding"], {
      defaultFor: ["embedding"],
    }),
  ],
  gemini: [
    suggest("gemini-3.6-flash", "Gemini 3.6 Flash", chatLike, {
      defaultFor: chatLike,
    }),
    suggest("gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", chatLike),
    suggest(
      "gemini-3.1-flash-image",
      "Gemini 3.1 Flash Image",
      ["imageGenerate", "imageEdit"],
      { defaultFor: ["imageGenerate", "imageEdit"] },
    ),
    suggest(embeddingModelOf.gemini, "Gemini Embedding 001", ["embedding"], {
      defaultFor: ["embedding"],
    }),
  ],
  claude: [
    suggest("claude-sonnet-4-6", "Claude Sonnet 4.6", chatLike, {
      defaultFor: chatLike,
    }),
    suggest("claude-haiku-4-5-20251001", "Claude Haiku 4.5", chatLike),
  ],
  deepseek: [
    suggest("deepseek-flash", "DeepSeek Flash", ["chat"], {
      defaultFor: ["chat"],
    }),
  ],
}

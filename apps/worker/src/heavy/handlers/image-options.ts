import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import {
  type AIGenerateImageQualityType,
  type AIPlatformImageSize,
  aiPlatformImageSize,
} from "@chatbotx.io/flow-config"

const GPT_IMAGE_QUALITY_MAP: Record<
  AIGenerateImageQualityType,
  "auto" | "high" | "medium" | "low"
> = {
  auto: "auto",
  hd: "high",
  md: "medium",
  ld: "low",
}

const DALL_E_QUALITY_MAP: Record<
  AIGenerateImageQualityType,
  "auto" | "hd" | "standard"
> = {
  auto: "auto",
  hd: "hd",
  md: "standard",
  ld: "standard",
}

export function getOpenAIImageQuality(
  modelId: string,
  quality: AIGenerateImageQualityType,
) {
  return modelId.startsWith("gpt-image") || modelId.startsWith("chatgpt-image")
    ? GPT_IMAGE_QUALITY_MAP[quality]
    : DALL_E_QUALITY_MAP[quality]
}

const EDIT_IMAGE_QUALITY_MAP: Record<
  string,
  "auto" | "low" | "medium" | "high"
> = {
  auto: "auto",
  low: "low",
  medium: "medium",
  high: "high",
  ld: "low",
  md: "medium",
  hd: "high",
}

export function getOpenAIEditImageQuality(quality: string) {
  const normalizedQuality = EDIT_IMAGE_QUALITY_MAP[quality]

  if (!normalizedQuality) {
    throw new Error(`Unsupported OpenAI image quality: ${quality}`)
  }

  return normalizedQuality
}

const OPENAI_SIZE_BY_RATIO: Record<
  Exclude<AIPlatformImageSize, "auto">,
  `${number}x${number}`
> = {
  "1:1": "1024x1024",
  "3:2": "1536x1024",
  "2:3": "1024x1536",
}

/**
 * An AI Platform image step stores a provider-neutral size (`auto`, `1:1`,
 * `3:2`, `2:3`); the platform's active provider decides how it is sent:
 * OpenAI as a pixel size, Gemini as an aspect ratio. `auto` (or a value from
 * before the step moved to the AI Platform) sends nothing: the provider picks.
 */
export function getPlatformImageSize(
  provider: PlatformAiProvider,
  size: string,
): { size?: `${number}x${number}`; aspectRatio?: `${number}:${number}` } {
  const parsed = aiPlatformImageSize.safeParse(size)
  if (!parsed.success || parsed.data === "auto") {
    return {}
  }
  switch (provider) {
    case "openai":
      return { size: OPENAI_SIZE_BY_RATIO[parsed.data] }
    case "gemini":
      return { aspectRatio: parsed.data }
    default:
      return {}
  }
}

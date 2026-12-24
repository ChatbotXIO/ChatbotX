import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"

export const capabilityKeys = {
  chat: "aiPlatform.capabilities.chat",
  imageInput: "aiPlatform.capabilities.imageInput",
  fileInput: "aiPlatform.capabilities.fileInput",
  imageGenerate: "aiPlatform.capabilities.imageGenerate",
  imageEdit: "aiPlatform.capabilities.imageEdit",
  speechToText: "aiPlatform.capabilities.speechToText",
  textToSpeech: "aiPlatform.capabilities.textToSpeech",
  embedding: "aiPlatform.capabilities.embedding",
} as const satisfies Record<PlatformAiCapability, string>

/** Model types the admin table filters and counts by (a model may have several). */
export const modelTypes = [
  "chat",
  "embedding",
  "image",
  "speechToText",
  "textToSpeech",
] as const
export type ModelType = (typeof modelTypes)[number]

export const modelTypeKeys = {
  chat: "aiPlatform.capabilities.chat",
  embedding: "aiPlatform.capabilities.embedding",
  image: "aiPlatform.models.typeImage",
  speechToText: "aiPlatform.models.typeStt",
  textToSpeech: "aiPlatform.models.typeTts",
} as const satisfies Record<ModelType, string>

export const typesOf = (capabilities: PlatformAiCapability[]): ModelType[] =>
  modelTypes.filter((type) =>
    type === "image"
      ? capabilities.includes("imageGenerate") ||
        capabilities.includes("imageEdit")
      : capabilities.includes(type),
  )

/** The section a model is listed under: one per model, in this order. */
export const modelGroups = ["chat", "embedding", "image", "speech"] as const
export type ModelGroup = (typeof modelGroups)[number]

export const modelGroupKeys = {
  chat: "aiPlatform.models.groups.chat",
  embedding: "aiPlatform.models.groups.embedding",
  image: "aiPlatform.models.groups.image",
  speech: "aiPlatform.models.groups.speech",
} as const satisfies Record<ModelGroup, string>

export const groupOf = (capabilities: PlatformAiCapability[]): ModelGroup => {
  if (capabilities.includes("chat")) {
    return "chat"
  }
  if (capabilities.includes("embedding")) {
    return "embedding"
  }
  if (
    capabilities.includes("imageGenerate") ||
    capabilities.includes("imageEdit")
  ) {
    return "image"
  }
  return "speech"
}

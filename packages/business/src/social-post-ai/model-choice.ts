import {
  type AIAgentModelConfig,
  type AIAgentProvider,
  aiAgentProviders,
  type PostAiChoice,
} from "@chatbotx.io/database/partials"
import {
  AI_VIDEO_DEFAULT_RESOLUTION,
  AI_VIDEO_DEFAULT_WATERMARK,
} from "@chatbotx.io/utils/video-models"

// Client-safe (the builder's pickers import it): nothing here reads a database.

/** Nonempty on the wire for Posts and Feed. Outside the Platform model ID alphabet. */
export const PLATFORM_DEFAULT_MODEL = "@default"
const OPENAI_COMPATIBLE_ID = /^\d{1,30}$/

/** A model choice as the request carries it: both fields, or neither. */
export type AiModelChoice = {
  integrationId: string
  model: string
}

/**
 * `integrationId` is a connected provider name (`openai`, `gemini`, `claude`,
 * `deepseek`, `openrouter`, `muse`: one integration per provider per workspace)
 * or the id of an OpenAI-compatible integration (digits).
 */
export const isAiIntegrationId = (value: string): boolean =>
  value === "aiPlatform" ||
  aiAgentProviders.safeParse(value).success ||
  OPENAI_COMPATIBLE_ID.test(value)

/** The `modelConfig` a choice stands for, in the shape AI agents and translation store. Check `isAiIntegrationId` first. */
export const modelConfigFromChoice = (
  choice: AiModelChoice,
): AIAgentModelConfig => {
  if (choice.integrationId === "aiPlatform") {
    return {
      kind: "aiPlatform",
      model: choice.model === PLATFORM_DEFAULT_MODEL ? "" : choice.model,
    }
  }
  const provider = aiAgentProviders.safeParse(choice.integrationId)
  if (provider.success) {
    return { model: choice.model, provider: provider.data }
  }
  return {
    integrationId: choice.integrationId,
    kind: "openaiCompatible",
    model: choice.model,
  }
}

export type PostAiOption = {
  label: string
  value: string
  voices?: string[]
  creditsPerCall?: number
}

/**
 * The models a connected AI can be asked to use for each Posts AI task, with
 * the provider's display name. Business cannot import `@chatbotx.io/ai`
 * (which depends on it), so the one catalog lives there (`postAiCatalog` in
 * `packages/ai/src/models`) and each caller passes it in.
 */
export type PostAiCatalog = {
  chat: Record<AIAgentProvider, { label: string; models: PostAiOption[] }>
  /** Only the providers that can draw images. */
  image: Partial<Record<AIAgentProvider, PostAiOption[]>>
  voiceModels: PostAiOption[]
}

/** The resolution and watermark a video choice stands for (a choice saved without them uses the BytePlus defaults). The one place this rule lives. */
export const videoSettingsOf = (
  choice: PostAiChoice,
): { resolution: string; watermark: boolean } => ({
  resolution: choice.resolution ?? AI_VIDEO_DEFAULT_RESOLUTION,
  watermark: choice.watermark ?? AI_VIDEO_DEFAULT_WATERMARK,
})

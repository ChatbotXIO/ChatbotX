import type { AIProvider } from "./ai-provider"

/**
 * Stored model IDs that runtime maps to a current model. Shared by the AI
 * factory (`normalizeAIModelId`) and the platform-key save gate so both check
 * the same model.
 */
export const legacyAIModelIdMap: Partial<
  Record<AIProvider, Readonly<Record<string, string>>>
> = {
  deepseek: {
    "deepseek-v4-flash": "deepseek-flash",
  },
  claude: {
    "claude-3-5-sonnet-20241022": "claude-sonnet-4-6",
    "claude-3-5-haiku-20241022": "claude-haiku-4-5-20251001",
    "claude-3-opus-20240229": "claude-opus-4-8",
    "claude-3-sonnet-20240229": "claude-sonnet-4-6",
    "claude-3-haiku-20240307": "claude-haiku-4-5-20251001",
    "claude-opus-4.6": "claude-opus-4-6",
    "claude-4.5-haiku-20251001": "claude-haiku-4-5-20251001",
    // Retired on the Anthropic API on 2026-11-30.
    "claude-sonnet-4-5-20250929": "claude-sonnet-5",
    "claude-4.5-sonnet-20250929": "claude-sonnet-5",
    "claude-sonnet-4.5-20250929": "claude-sonnet-5",
    "claude-4.5-opus-20251101": "claude-opus-4-5-20251101",
  },
  gemini: {
    "gemini-3-flash": "gemini-3.5-flash",
    "gemini-2.5-flash-lite": "gemini-3.5-flash",
    "gemini-2.5-flash": "gemini-3.5-flash",
    "gemini-2.5-pro": "gemini-3.5-flash",
    "gemini-3.1-flash-image-preview": "gemini-3.1-flash-image",
    "gemini-3-pro-image-preview": "gemini-3-pro-image",
  },
  openrouter: {
    "anthropic/claude-3-5-sonnet": "anthropic/claude-sonnet-4.5",
    "anthropic/claude-3-5-haiku": "anthropic/claude-haiku-4.5",
    "google/gemini-2.5-pro-preview": "google/gemini-2.5-pro",
  },
}

/** Maps a legacy model ID to the current one; never throws. */
export const normalizeLegacyAIModelId = (
  provider: AIProvider,
  modelId: string,
): string => legacyAIModelIdMap[provider]?.[modelId] ?? modelId

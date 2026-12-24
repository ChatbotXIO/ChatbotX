import type { PostAiCatalog } from "@chatbotx.io/business/post-ai-model-choice"
import type { AIProvider } from "../schemas/ai-model"
import { geminiImageModelOptions } from "./gemini"
import { museImageModelOptions } from "./muse"
import { openAITTSModelOptions, openaiImageModelOptions } from "./openai"
import { aiChatProviders } from "./registry"

export const aiProviderLabels: Record<AIProvider, string> = {
  aiPlatform: "AI Platform",
  claude: "Claude",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  muse: "Muse",
  openai: "OpenAI",
  openrouter: "OpenRouter",
}

const chatOf = (provider: AIProvider) => ({
  label: aiProviderLabels[provider],
  models:
    aiChatProviders.find((entry) => entry.provider === provider)
      ?.modelOptions ?? [],
})

/**
 * The models Posts AI offers for each task, from the catalogs above. Business
 * cannot import this package (it depends on business), so every caller of
 * `postAiChoiceService` passes this in instead of business restating the lists.
 */
export const postAiCatalog: PostAiCatalog = {
  chat: {
    claude: chatOf("claude"),
    deepseek: chatOf("deepseek"),
    gemini: chatOf("gemini"),
    muse: chatOf("muse"),
    openai: chatOf("openai"),
    openrouter: chatOf("openrouter"),
  },
  image: {
    gemini: geminiImageModelOptions,
    muse: museImageModelOptions,
    openai: openaiImageModelOptions,
  },
  voiceModels: openAITTSModelOptions,
}

import { createAnthropic } from "@ai-sdk/anthropic"
import { createDeepSeek } from "@ai-sdk/deepseek"
import { createGoogle } from "@ai-sdk/google"
import { createOpenAI } from "@ai-sdk/openai"
import { createOpenRouter } from "@openrouter/ai-sdk-provider"
import { type AIByokProvider, aiProviders } from "../schemas"
import { createMuse } from "./muse"

/**
 * SDK provider-factory per AI provider. Shared with the server factory so that
 * adding a new provider only requires a single entry here.
 */
export const providerSdkFactories = {
  [aiProviders.enum.openai]: createOpenAI,
  [aiProviders.enum.gemini]: createGoogle,
  [aiProviders.enum.claude]: createAnthropic,
  [aiProviders.enum.deepseek]: createDeepSeek,
  [aiProviders.enum.openrouter]: createOpenRouter,
  [aiProviders.enum.muse]: createMuse,
} as const satisfies Record<AIByokProvider, unknown>

const providerApiKeyEnvVar: Partial<Record<AIByokProvider, string>> = {
  [aiProviders.enum.openai]: "OPENAI_API_KEY",
  [aiProviders.enum.gemini]: "GOOGLE_GENERATIVE_AI_API_KEY",
  [aiProviders.enum.claude]: "ANTHROPIC_API_KEY",
  [aiProviders.enum.deepseek]: "DEEPSEEK_API_KEY",
  [aiProviders.enum.openrouter]: "OPENROUTER_API_KEY",
  [aiProviders.enum.muse]: "MODEL_API_KEY",
}

export const getAIProviderInstance = (provider: AIByokProvider) => {
  const createProvider = providerSdkFactories[provider]
  const envVar = providerApiKeyEnvVar[provider]
  if (!envVar) {
    throw new Error(`Provider ${provider} does not have a default env API key`)
  }
  return createProvider({ apiKey: process.env[envVar] })
}

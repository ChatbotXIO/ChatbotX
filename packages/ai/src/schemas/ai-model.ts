import { z } from "zod"

/**
 * Providers a workspace connects with its own key: each has an integration
 * row (`Integration<Provider>`) and an SDK factory.
 */
export const byokAiProviders = z.enum([
  "openai",
  "gemini",
  "claude",
  "deepseek",
  "openrouter",
  "muse",
])
export type AIByokProvider = z.infer<typeof byokAiProviders>

/**
 * Every provider a flow step can name. `aiPlatform` is virtual: it has no
 * integration row; the run uses the workspace tenant's AI Platform key (one
 * of openai/gemini/claude/deepseek) and is paid with AI credits. Resolved by
 * `createPlatformLanguageModel` (`@chatbotx.io/ai/platform`), never by
 * `getAIIntegrationInDB`.
 */
export const aiProviders = z.enum([...byokAiProviders.options, "aiPlatform"])
export type AIProvider = z.infer<typeof aiProviders>

export const isByokAiProvider = (
  provider: string,
): provider is AIByokProvider => byokAiProviders.safeParse(provider).success

export const aiModelConfigSchema = z.object({
  provider: aiProviders,
  model: z.string(),
  temperature: z.number().min(0).max(2).default(0.7),
  maxTokens: z.number().optional(),
  topP: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  presencePenalty: z.number().optional(),
})

export type AIModelConfig = z.infer<typeof aiModelConfigSchema>

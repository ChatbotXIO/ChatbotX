import { z } from "zod"

/**
 * Every AI Agent provider a workspace can connect (own key). Lives in the
 * database partials so `@chatbotx.io/business` can validate against it without
 * importing `@chatbotx.io/ai` (which depends on business — a cycle).
 * `@chatbotx.io/ai` re-exports it from `schemas/ai-model.ts`.
 */
export const aiProviders = z.enum([
  "openai",
  "gemini",
  "claude",
  "deepseek",
  "openrouter",
  "muse",
])
export type AIProvider = z.infer<typeof aiProviders>

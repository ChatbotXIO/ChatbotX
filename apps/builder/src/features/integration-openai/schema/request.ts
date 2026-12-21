import { openaiModels } from "@chatbotx.io/ai"
import type { IntegrationOpenAIModel } from "@chatbotx.io/database/types"
import { z } from "zod"

export type IntegrationOpenAIResource = Pick<
  IntegrationOpenAIModel,
  "id" | "autoReply"
>

export const connectOpenAISchema = z.object({
  apiKey: z.string(),
  model: openaiModels.default(openaiModels.enum["gpt-5.4-mini"]),
  temperature: z.coerce.number().min(0).max(2),
  maxOutputTokens: z.coerce.number().int().min(1).max(8192),
})
export type ConnectOpenAISchema = z.infer<typeof connectOpenAISchema>

export const updateOpenAIRequest = z
  .object({
    autoReply: z.boolean(),
  })
  .partial()
export type UpdateOpenAIRequest = z.infer<typeof updateOpenAIRequest>

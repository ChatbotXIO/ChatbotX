import { openaiModels } from "@chatbotx.io/ai"
import type { IntegrationOpenAIModel } from "@chatbotx.io/database/types"
import { z } from "zod"
import { withCredentialSource } from "@/features/integration-ai/schema/credential-source"

export type IntegrationOpenAIResource = IntegrationOpenAIModel

export const connectOpenAISchema = withCredentialSource(
  z.object({
    model: openaiModels.optional(),
    temperature: z.coerce.number().min(0).max(2),
    maxOutputTokens: z.coerce.number().int().min(1).max(8192),
  }),
)
export type ConnectOpenAISchema = z.infer<typeof connectOpenAISchema>

export const updateOpenAIRequest = z
  .object({
    autoReply: z.boolean(),
  })
  .partial()
export type UpdateOpenAIRequest = z.infer<typeof updateOpenAIRequest>

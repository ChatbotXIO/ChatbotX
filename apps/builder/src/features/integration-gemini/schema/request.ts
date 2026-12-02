import { z } from "zod"
import { withCredentialSource } from "@/features/integration-ai/schema/credential-source"
import { geminiModels } from "@/features/integration-gemini/schema/models"

export const connectGeminiRequest = withCredentialSource(
  z.object({
    model: geminiModels.optional(),
    temperature: z.number().min(0).max(1).default(0.4),
    maxOutputTokens: z.number().min(1).default(1024),
  }),
)
export type ConnectGeminiRequest = z.infer<typeof connectGeminiRequest>

export const updateGeminiRequest = z.object({
  autoReply: z.boolean().optional(),
})
export type UpdateGeminiRequest = z.infer<typeof updateGeminiRequest>

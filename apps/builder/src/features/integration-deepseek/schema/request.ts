import { deepseekModels } from "@chatbotx.io/ai"
import { z } from "zod"
import { withCredentialSource } from "@/features/integration-ai/schema/credential-source"

export const connectDeepSeekSchema = withCredentialSource(
  z.object({
    model: deepseekModels.optional(),
    temperature: z.number().min(0).max(1).default(0.4),
    maxOutputTokens: z.number().min(1).default(1024),
  }),
)
export type ConnectDeepSeekSchema = z.infer<typeof connectDeepSeekSchema>

export const updateDeepSeekRequest = z.object({
  autoReply: z.boolean().optional(),
})
export type UpdateDeepSeekRequest = z.infer<typeof updateDeepSeekRequest>

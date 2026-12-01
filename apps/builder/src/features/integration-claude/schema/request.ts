import { claudeModels } from "@chatbotx.io/ai"
import { z } from "zod"
import { withCredentialSource } from "@/features/integration-ai/schema/credential-source"

export const connectClaudeSchema = withCredentialSource(
  z.object({
    // Keep in sync with the claude entry in `aiChatProviders` (models/registry.ts).
    model: claudeModels.optional(),
    temperature: z.number().min(0).max(1).default(0.4),
    maxOutputTokens: z.number().min(1).default(1024),
  }),
)
export type ConnectClaudeSchema = z.infer<typeof connectClaudeSchema>

export const updateClaudeRequest = z.object({
  autoReply: z.boolean().optional(),
})
export type UpdateClaudeRequest = z.infer<typeof updateClaudeRequest>

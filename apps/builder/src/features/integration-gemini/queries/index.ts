import { integrationGeminiService } from "@chatbotx.io/business"
import type { IntegrationGeminiResource } from "../schema/resource"

export const findIntegrationGemini = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationGeminiResource | null> => {
  const row = await integrationGeminiService.findByWorkspaceId(workspaceId)
  return row ? { id: row.id, autoReply: row.autoReply } : null
}

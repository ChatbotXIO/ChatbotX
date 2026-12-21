import { integrationOpenAIService } from "@chatbotx.io/business"
import type { IntegrationOpenAIResource } from "../schema/request"

export const findIntegrationOpenAI = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<{
  data: IntegrationOpenAIResource | null
}> => {
  const row = await integrationOpenAIService.findByWorkspaceId(workspaceId)

  return {
    data: row ? { id: row.id, autoReply: row.autoReply } : null,
  }
}

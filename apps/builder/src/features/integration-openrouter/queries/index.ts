import { integrationOpenRouterService } from "@chatbotx.io/business"
import type { IntegrationOpenrouterResource } from "../schema/resource"

export const findIntegrationOpenRouter = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationOpenrouterResource | null> => {
  const row = await integrationOpenRouterService.findByWorkspaceId(workspaceId)
  return row ? { id: row.id, autoReply: row.autoReply } : null
}

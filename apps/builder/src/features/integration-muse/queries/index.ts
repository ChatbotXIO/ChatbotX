import { integrationMuseService } from "@chatbotx.io/business"
import type { IntegrationMuseResource } from "../schema/resource"

export const findIntegrationMuse = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationMuseResource | null> => {
  const row = await integrationMuseService.findByWorkspaceId(workspaceId)
  return row ? { id: row.id, autoReply: row.autoReply } : null
}

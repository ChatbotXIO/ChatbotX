import { integrationClaudeService } from "@chatbotx.io/business"
import type { IntegrationClaudeResource } from "../schema/resource"

export const findIntegrationClaude = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationClaudeResource | null> => {
  const row = await integrationClaudeService.findByWorkspaceId(workspaceId)
  return row ? { id: row.id, autoReply: row.autoReply } : null
}

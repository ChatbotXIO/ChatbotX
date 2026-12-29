import { byokAiProviders } from "@chatbotx.io/ai"
import { integrationService } from "@chatbotx.io/business"
import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { cache } from "react"

// Share the workspace status between the AI layout and the agents page.
export const getAiPlatformStatus = cache((workspaceId: string) =>
  aiPlatformWorkspaceService.getStatus({ workspaceId }),
)

export async function hasAIIntegration(workspaceId: string): Promise<boolean> {
  const hasOwnProvider = await integrationService.hasIntegrationOfTypes({
    workspaceId,
    integrationTypes: [...byokAiProviders.options],
  })
  if (hasOwnProvider) {
    return true
  }

  const platform = await getAiPlatformStatus(workspaceId)
  return platform.enabled && platform.available
}

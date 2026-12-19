import {
  type AiPlatformWorkspaceStatus,
  aiPlatformWorkspaceService,
} from "@chatbotx.io/business/ai-platform"

/**
 * The workspace calls of the AI Platform. The public API and the Integrations
 * card's server action both call these.
 */
export const getAiPlatformStatusFor = (
  workspaceId: string,
): Promise<AiPlatformWorkspaceStatus> =>
  aiPlatformWorkspaceService.getStatus({ workspaceId })

export const setAiPlatformEnabledFor = (props: {
  workspaceId: string
  enabled: boolean
}): Promise<AiPlatformWorkspaceStatus> =>
  aiPlatformWorkspaceService.setEnabled(props)

export const isAiPlatformAvailableFor = (
  workspaceId: string,
): Promise<boolean> => aiPlatformWorkspaceService.isAvailable({ workspaceId })

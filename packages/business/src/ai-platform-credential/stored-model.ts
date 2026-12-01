import type { AiPlatformAgentProvider } from "@chatbotx.io/database/partials"
import { aiAgentIntegrationRepository } from "@chatbotx.io/database/repositories"
import { AuthType } from "@chatbotx.io/sdk"

/**
 * The model already stored on a workspace's AI integration — what a switch
 * to the platform key without a new `model` will run.
 */
export const findStoredAgentModel = async (
  workspaceId: string,
  provider: AiPlatformAgentProvider,
): Promise<string | undefined> =>
  (
    await aiAgentIntegrationRepository.findForWorkspace({
      workspaceId,
      provider,
    })
  )?.model ?? undefined

/**
 * Whether the workspace connected this provider with the platform key — the
 * only case where the model policy applies to its steps and settings.
 */
export const isPlatformManagedAgent = async (
  workspaceId: string,
  provider: AiPlatformAgentProvider,
): Promise<boolean> => {
  const row = await aiAgentIntegrationRepository.findForWorkspace({
    workspaceId,
    provider,
  })
  const auth = row?.auth as { authType?: unknown } | null | undefined
  return auth?.authType === AuthType.platformManaged
}

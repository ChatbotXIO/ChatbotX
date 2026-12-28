import { workspaceService } from "@chatbotx.io/business"
import {
  type AIAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"

type AiCreditSwitches = {
  aiPlatformEnabled: boolean
  aiPlatformAutoReply: boolean
  aiPlatformFallback: boolean
}

/** Whether credit runs only after the own keys failed or are missing. */
export function isCreditBackup(workspace: AiCreditSwitches): boolean {
  return (
    workspace.aiPlatformEnabled &&
    !workspace.aiPlatformAutoReply &&
    workspace.aiPlatformFallback
  )
}

/** Credit runs first (Auto Reply), after the own keys (backup), or not at all. */
export function orderOwnAndCredit<Own, Credit>(
  workspace: AiCreditSwitches,
  own: readonly Own[],
  credit: readonly Credit[],
): (Own | Credit)[] {
  if (!workspace.aiPlatformEnabled) {
    return [...own]
  }
  if (workspace.aiPlatformAutoReply) {
    return [...credit, ...own]
  }
  return isCreditBackup(workspace) ? [...own, ...credit] : [...own]
}

export function orderAutoReplyModels(
  models: AIAgentProviderModels,
  workspace: AiCreditSwitches,
): AIAgentProviderModels {
  const own = models.filter((entry) => !isAiPlatformModelConfig(entry))
  const platform = models.filter(isAiPlatformModelConfig)
  if (!platform.length) {
    platform.push({ kind: "aiPlatform", model: "" })
  }
  return orderOwnAndCredit(workspace, own, platform)
}

export async function autoReplyModels(
  workspaceId: string,
  models: AIAgentProviderModels,
) {
  const workspace = await workspaceService.findById({
    id: workspaceId,
    fresh: true,
  })
  return orderAutoReplyModels(models, workspace)
}

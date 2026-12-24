import { workspaceService } from "@chatbotx.io/business"
import {
  type AIAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"

export function orderAutoReplyModels(
  models: AIAgentProviderModels,
  workspace: { aiPlatformEnabled: boolean; aiPlatformAutoReply: boolean },
): AIAgentProviderModels {
  const own = models.filter((entry) => !isAiPlatformModelConfig(entry))
  if (!(workspace.aiPlatformEnabled && workspace.aiPlatformAutoReply)) {
    return own
  }
  const platform = models.filter(isAiPlatformModelConfig)
  if (!platform.length) {
    platform.push({ kind: "aiPlatform", model: "" })
  }
  return [...platform, ...own]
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

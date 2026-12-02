import {
  type AIProviderInstance,
  aiIntegrationService,
  createAIProviderInstance,
  createOpenaiCompatibleModelInstance,
} from "@chatbotx.io/ai/server"
import { integrationOpenaiCompatibleService } from "@chatbotx.io/business"
import type {
  AIAgentModelConfig,
  AIAgentOpenaiCompatibleProviderModel,
  AIAgentProvider,
} from "@chatbotx.io/database/partials"
import { normalizeLegacyAIModelId } from "@chatbotx.io/database/partials/ai-models/legacy"
import type { LanguageModel } from "ai"
import { logger } from "../logger"

export type ReplyAIProvider = AIAgentProvider | "openaiCompatible"

export function isOpenaiCompatibleProviderModel(
  providerInfo: AIAgentModelConfig,
): providerInfo is AIAgentOpenaiCompatibleProviderModel {
  return "kind" in providerInfo && providerInfo.kind === "openaiCompatible"
}

export function getProviderName(
  providerInfo: AIAgentModelConfig,
): ReplyAIProvider {
  return isOpenaiCompatibleProviderModel(providerInfo)
    ? "openaiCompatible"
    : providerInfo.provider
}

export async function createReplyModel(props: {
  providerInfo: AIAgentModelConfig
  workspaceId: string
}): Promise<null | {
  model: LanguageModel
  providerInstance?: AIProviderInstance
}> {
  const { providerInfo, workspaceId } = props

  if (isOpenaiCompatibleProviderModel(providerInfo)) {
    const integration =
      await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
        workspaceId,
        id: providerInfo.integrationId,
      })

    if (!(integration?.enabled && integration.autoReply)) {
      logger.debug(
        {
          workspaceId,
          integrationId: providerInfo.integrationId,
          integrationFound: Boolean(integration),
          enabled: integration?.enabled ?? null,
          autoReply: integration?.autoReply ?? null,
        },
        "[automated-response] openaiCompatible provider skipped: integration missing, disabled, or auto-reply off",
      )
      return null
    }

    return {
      model: createOpenaiCompatibleModelInstance({
        integration,
        modelId: providerInfo.model,
      }),
    }
  }

  // Runtime boundary: a platform-managed row comes back with an in-memory
  // grant (its provider instance admits every HTTP request), or `null` when
  // the platform key is unavailable — skipped like a missing integration.
  const integration = await aiIntegrationService.findBy({
    workspaceId,
    provider: providerInfo.provider,
    autoReply: true,
  })

  if (!integration) {
    logger.debug(
      { workspaceId, provider: providerInfo.provider },
      "[automated-response] provider skipped: no usable auto-reply-enabled integration found",
    )
    return null
  }

  // Same id the save gates and the policy use (`createAIModelInstance`): a
  // stored legacy id must not be refused as "not enabled" on a platform key.
  const modelId = normalizeLegacyAIModelId(
    providerInfo.provider,
    providerInfo.model,
  )
  const providerInstance = createAIProviderInstance({
    model: integration,
    provider: providerInfo.provider,
    call: { model: modelId, capability: "chat" },
  })

  return {
    model: providerInstance(modelId),
    providerInstance,
  }
}

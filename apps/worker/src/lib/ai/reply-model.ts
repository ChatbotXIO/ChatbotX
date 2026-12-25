import { createPlatformLanguageModel } from "@chatbotx.io/ai/platform"
import {
  type AIProviderInstance,
  createAIProviderInstance,
  createOpenaiCompatibleModelInstance,
  getAIIntegrationInDB,
} from "@chatbotx.io/ai/server"
import { integrationOpenaiCompatibleService } from "@chatbotx.io/business"
import {
  isAiPlatformError,
  type PlatformAiStep,
} from "@chatbotx.io/business/ai-platform/client"
import {
  type AIAgentModelConfig,
  type AIAgentOpenaiCompatibleProviderModel,
  type AIAgentProvider,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import type { LanguageModel } from "ai"
import { logger } from "../logger"

export type ReplyAIProvider =
  | AIAgentProvider
  | "openaiCompatible"
  | "aiPlatform"

export function isOpenaiCompatibleProviderModel(
  providerInfo: AIAgentModelConfig,
): providerInfo is AIAgentOpenaiCompatibleProviderModel {
  return "kind" in providerInfo && providerInfo.kind === "openaiCompatible"
}

export function getProviderName(
  providerInfo: AIAgentModelConfig,
): ReplyAIProvider {
  if (isAiPlatformModelConfig(providerInfo)) {
    return "aiPlatform"
  }
  return isOpenaiCompatibleProviderModel(providerInfo)
    ? "openaiCompatible"
    : providerInfo.provider
}

/**
 * The language model of one chain entry, or `null` when the workspace cannot
 * use it (no usable integration; AI Platform turned off, not configured or
 * unable to do `platformStep`), so callers go on to the next entry. An AI
 * Platform model checks and charges credits on each call: running out
 * surfaces as an `AiPlatformError` from the call itself.
 */
export async function createReplyModel(props: {
  providerInfo: AIAgentModelConfig
  workspaceId: string
  /** What the model is used for on AI Platform; default an AI Agent reply. */
  attemptedModels?: Set<string>
  platformStep?: PlatformAiStep
}): Promise<null | {
  model: LanguageModel
  modelId?: string
  providerInstance?: AIProviderInstance
}> {
  const { providerInfo, workspaceId } = props

  if (isAiPlatformModelConfig(providerInfo)) {
    try {
      const platform = await createPlatformLanguageModel({
        workspaceId,
        step: props.platformStep ?? { stepType: "aiGenerateTextAgent" },
        modelId: providerInfo.model,
      })
      const key = `${platform.provider}:${platform.providerModelId ?? platform.modelId}`
      if (props.attemptedModels?.has(key)) {
        return null
      }
      props.attemptedModels?.add(key)
      return { model: platform.model, modelId: platform.modelId }
    } catch (error) {
      if (!isAiPlatformError(error)) {
        throw error
      }
      logger.debug(
        { workspaceId, reason: error.reason },
        "[automated-response] aiPlatform provider skipped",
      )
      return null
    }
  }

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

  const integration = await getAIIntegrationInDB({
    workspaceId,
    provider: providerInfo.provider,
    autoReply: true,
  })

  if (!integration) {
    logger.debug(
      { workspaceId, provider: providerInfo.provider },
      "[automated-response] provider skipped: no auto-reply-enabled integration found",
    )
    return null
  }

  const providerInstance = createAIProviderInstance({
    model: integration,
    provider: providerInfo.provider,
  })

  return {
    model: providerInstance(providerInfo.model),
    providerInstance,
  }
}

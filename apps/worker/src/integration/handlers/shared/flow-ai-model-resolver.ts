import type { AIProvider } from "@chatbotx.io/ai"
import { createPlatformLanguageModel } from "@chatbotx.io/ai/platform"
import {
  aiIntegrationService,
  createAIModelInstance,
  createOpenaiCompatibleModelInstance,
} from "@chatbotx.io/ai/server"
import { integrationOpenaiCompatibleService } from "@chatbotx.io/business"
import type { PlatformAiStep } from "@chatbotx.io/business/ai-platform/client"
import type { IntegrationOpenaiCompatibleModel } from "@chatbotx.io/database/types"
import type { LanguageModel } from "ai"

type NativeFlowAIProvider = AIProvider
type OpenaiCompatibleFlowAIProvider = "openaiCompatible"

export type FlowAIModelConfig = {
  workspaceId: string
  conversationId?: string
  provider: NativeFlowAIProvider | OpenaiCompatibleFlowAIProvider
  modelId: string
  integrationId?: string
  /**
   * The step being run, for `provider: "aiPlatform"`: decides the capability
   * the model needs (reading an image, a PDF, or plain chat). Defaults to a
   * chat step.
   */
  platformStep?: PlatformAiStep
}

export type ResolveFlowAIModelResult =
  | {
      ok: true
      model: LanguageModel
      integration?: IntegrationOpenaiCompatibleModel
    }
  | {
      ok: false
      reason:
        | "ai_integration_missing"
        | "openai_compatible_integration_missing_or_disabled"
      message: string
    }

/**
 * The language model a flow AI step runs.
 *
 * `aiPlatform` builds the model through the AI Platform factory (key of the
 * workspace's tenant, credit middleware); it never reads an integration row
 * and throws `AiPlatformError` (not retried) when the workspace cannot run on
 * the AI Platform: the step's `catch` writes it to the Error Log.
 */
export async function resolveFlowAIModel(
  props: FlowAIModelConfig,
): Promise<ResolveFlowAIModelResult> {
  if (props.provider === "aiPlatform") {
    const { model } = await createPlatformLanguageModel({
      workspaceId: props.workspaceId,
      step: props.platformStep ?? { stepType: "aiGenerateText" },
      modelId: props.modelId,
    })
    return { ok: true, model }
  }

  if (props.provider === "openaiCompatible") {
    if (!props.integrationId) {
      return {
        ok: false,
        reason: "openai_compatible_integration_missing_or_disabled",
        message: "OpenAI-compatible integration is not configured",
      }
    }

    const integration =
      await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
        workspaceId: props.workspaceId,
        id: props.integrationId,
      })

    if (!integration?.enabled) {
      return {
        ok: false,
        reason: "openai_compatible_integration_missing_or_disabled",
        message: "OpenAI-compatible integration is missing or disabled",
      }
    }

    return {
      ok: true,
      integration,
      model: createOpenaiCompatibleModelInstance({
        integration,
        modelId: props.modelId,
      }),
    }
  }

  const aiConfig = await aiIntegrationService.findBy({
    workspaceId: props.workspaceId,
    provider: props.provider,
  })

  if (!aiConfig) {
    return {
      ok: false,
      reason: "ai_integration_missing",
      message: `AI integration not found for provider ${props.provider}`,
    }
  }

  return {
    ok: true,
    model: createAIModelInstance({
      model: aiConfig,
      provider: props.provider,
      modelId: props.modelId,
      traceId: props.conversationId,
    }),
  }
}

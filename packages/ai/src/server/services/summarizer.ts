import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { workspaceService } from "@chatbotx.io/business/workspace"
import {
  type AIAgentModelConfig,
  type AIAgentOpenaiCompatibleProviderModel,
  type AIAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { defaultAIModels } from "@chatbotx.io/flow-config"
import type { LanguageModel } from "ai"
import { aiTimeouts } from "../../constants"
import { logger } from "../../logger"
import { byokAiProviders } from "../../schemas/ai-model"
import { getCachedAIIntegration } from "../cache"
import type { AIMessage } from "../cache/schema"
import {
  createAIModelInstance,
  getOpenaiCompatibleAutoReplyIntegrationInDB,
  getOpenaiCompatibleIntegrationInDB,
} from "../factory"
import { createOpenaiCompatibleModelInstance } from "../openai-compatible"
import { createPlatformLanguageModel } from "../platform/language-model"
import { generateSummary } from "./summary-generation"

type ProviderResult =
  | {
      provider: string
      integration: NonNullable<
        Awaited<ReturnType<typeof getCachedAIIntegration>>
      >
      kind: "legacy"
      modelId: string
    }
  | {
      provider: "openaiCompatible"
      integration: NonNullable<
        Awaited<ReturnType<typeof getOpenaiCompatibleAutoReplyIntegrationInDB>>
      >
      kind: "openaiCompatible"
      modelId: string
    }
  | {
      provider: "aiPlatform"
      /** Checks and charges AI credits on each call. */
      model: LanguageModel
      kind: "aiPlatform"
      attemptKey: string
    }

type LegacyProviderResult = Extract<ProviderResult, { kind: "legacy" }>

export type SummaryResult =
  | { success: true; summary: string }
  | {
      success: false
      reason: "unavailable" | "providerError" | "invalidSummary"
    }

export async function summarizeConversation(props: {
  workspaceId: string
  messages: Pick<AIMessage, "role" | "content">[]
  existingSummary?: string
  preferredModels?: AIAgentProviderModels
}): Promise<SummaryResult> {
  const { workspaceId, preferredModels } = props
  const attempted = new Set<string>()
  let triedOwnKey = false
  const deadline = AbortSignal.timeout(aiTimeouts.aiTotal)
  // The retry budget is shared by the whole run, including fallbacks and splits.
  const budget = { retries: 2, deadline }
  let failure: SummaryResult = { success: false, reason: "unavailable" }

  async function attempt(entry: ProviderResult): Promise<SummaryResult | null> {
    const owner =
      entry.kind === "openaiCompatible" ? entry.integration.id : entry.provider
    const key =
      entry.kind === "aiPlatform"
        ? entry.attemptKey
        : `${owner}:${entry.modelId}`
    if (attempted.has(key) || deadline.aborted) {
      return null
    }
    attempted.add(key)
    if (entry.kind !== "aiPlatform") {
      triedOwnKey = true
    }
    try {
      const summary = await generateSummary(
        modelOf(entry),
        props.messages,
        props.existingSummary,
        budget,
      )
      return summary
        ? { success: true, summary }
        : { success: false, reason: "invalidSummary" }
    } catch (error) {
      const refusal = isAiPlatformError(error)
      failure = {
        success: false,
        reason: refusal ? "unavailable" : "providerError",
      }
      logger.warn(
        {
          workspaceId,
          provider: entry.provider,
          reason: refusal ? error.reason : "providerError",
        },
        "[summarizer] Failed to generate summary",
      )
      return null
    }
  }

  // Preserve the existing opt-in BYOK fallback for workspaces without a usable
  // agent model. Do not try a different default after a BYOK request failed.
  async function attemptAnyOwnKey(): Promise<SummaryResult | null> {
    if (triedOwnKey || deadline.aborted) {
      return null
    }
    const fallback = await resolveAnyProviderResult(workspaceId)
    return fallback ? await attempt(fallback) : null
  }

  // Read from the switches: a chain with only AI credit entries looks the same
  // in both modes.
  const creditIsBackup =
    preferredModels?.some(isAiPlatformModelConfig) &&
    !(await workspaceService.findById({ id: workspaceId, fresh: true }))
      .aiPlatformAutoReply
  for (const model of preferredModels ?? []) {
    if (creditIsBackup && isAiPlatformModelConfig(model)) {
      const result = await attemptAnyOwnKey()
      if (result) {
        return result
      }
    }
    const entry = await resolveChainEntry(model, workspaceId)
    if (entry) {
      const result = await attempt(entry)
      if (result) {
        return result
      }
    }
  }

  return (await attemptAnyOwnKey()) ?? failure
}

function modelOf(providerResult: ProviderResult): LanguageModel {
  switch (providerResult.kind) {
    case "aiPlatform":
      return providerResult.model
    case "openaiCompatible":
      return createOpenaiCompatibleModelInstance({
        integration: providerResult.integration,
        modelId: providerResult.modelId,
      })
    default:
      return createAIModelInstance({
        model: providerResult.integration,
        provider: providerResult.provider,
        modelId: providerResult.modelId,
      })
  }
}

/** Any connected auto-reply AI, when the agent's own models give none. */
async function resolveAnyProviderResult(
  workspaceId: string,
): Promise<ProviderResult | null> {
  const legacyProviderResult = await Promise.any(
    byokAiProviders.options.map(
      async (provider): Promise<LegacyProviderResult> => {
        const integration = await getCachedAIIntegration({
          workspaceId,
          provider,
          autoReply: true,
        })
        if (!integration) {
          throw new Error(`no integration for ${provider}`)
        }
        return {
          provider,
          integration,
          kind: "legacy",
          modelId: defaultAIModels[provider as keyof typeof defaultAIModels],
        }
      },
    ),
  ).catch(() => null)

  return (
    legacyProviderResult ??
    (await getOpenaiCompatibleAutoReplyIntegrationInDB({ workspaceId }).then(
      (integration) =>
        integration
          ? {
              provider: "openaiCompatible" as const,
              integration,
              kind: "openaiCompatible" as const,
              modelId: integration.defaultModel,
            }
          : null,
    ))
  )
}

async function resolveChainEntry(
  preferredModel: AIAgentModelConfig,
  workspaceId: string,
): Promise<ProviderResult | null> {
  if (isAiPlatformModelConfig(preferredModel)) {
    try {
      const platform = await createPlatformLanguageModel({
        workspaceId,
        step: { stepType: "aiGenerateText" },
        modelId: preferredModel.model,
      })
      return {
        provider: "aiPlatform",
        model: platform.model,
        kind: "aiPlatform",
        // Aliases share a provider request, but a workspace key is a separate fallback.
        attemptKey: `aiPlatform:${platform.provider}:${platform.providerModelId}`,
      }
    } catch (error) {
      if (!isAiPlatformError(error)) {
        throw error
      }
      return null
    }
  }

  if (isOpenaiCompatibleProviderModel(preferredModel)) {
    const integration = await getOpenaiCompatibleIntegrationInDB({
      workspaceId,
      id: preferredModel.integrationId,
      autoReply: true,
    })
    return integration?.enabled
      ? {
          provider: "openaiCompatible",
          integration,
          kind: "openaiCompatible",
          modelId: preferredModel.model,
        }
      : null
  }

  const integration = await getCachedAIIntegration({
    workspaceId,
    provider: preferredModel.provider,
    autoReply: true,
  })
  return integration
    ? {
        provider: preferredModel.provider,
        integration,
        kind: "legacy",
        modelId: preferredModel.model,
      }
    : null
}

function isOpenaiCompatibleProviderModel(
  providerInfo: AIAgentModelConfig,
): providerInfo is AIAgentOpenaiCompatibleProviderModel {
  return "kind" in providerInfo && providerInfo.kind === "openaiCompatible"
}

import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import {
  type AIAgentModelConfig,
  type AIAgentOpenaiCompatibleProviderModel,
  type AIAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { defaultAIModels } from "@chatbotx.io/flow-config"
import { generateText, type LanguageModel } from "ai"
import { aiTimeouts, helpTexts, MAX_SUMMARY_LENGTH } from "../../constants"
import { logger } from "../../logger"
import { byokAiProviders } from "../../schemas/ai-model"
import { getCachedAIIntegration } from "../cache"
import {
  createAIModelInstance,
  getOpenaiCompatibleAutoReplyIntegrationInDB,
  getOpenaiCompatibleIntegrationInDB,
} from "../factory"
import { createOpenaiCompatibleModelInstance } from "../openai-compatible"
import { createPlatformLanguageModel } from "../platform/language-model"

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
      modelId: string
    }

type LegacyProviderResult = Extract<ProviderResult, { kind: "legacy" }>

export async function summarizeConversation(props: {
  workspaceId: string
  messages: Array<{ role: string; content: unknown }>
  existingSummary?: string
  preferredModels?: AIAgentProviderModels
}): Promise<string> {
  const { workspaceId, messages, existingSummary, preferredModels } = props

  const prompt = buildSummaryPrompt(messages, existingSummary)

  // 1. The caller's AI Agent models in order, then any connected AI. An AI
  // Platform model that cannot answer (no credits, turned off) hands over to
  // the next model of the chain.
  let startIndex = 0
  for (;;) {
    const preferred = await resolvePreferredProviderResult({
      preferredModels,
      workspaceId,
      startIndex,
    })
    const providerResult =
      preferred?.result ?? (await resolveAnyProviderResult(workspaceId))

    if (!providerResult) {
      logger.warn(
        { workspaceId },
        "[summarizer] No active AI integration found for summarization",
      )
      return existingSummary || ""
    }

    try {
      return await generateSummary(modelOf(providerResult), prompt)
    } catch (error) {
      if (
        preferred &&
        providerResult.kind === "aiPlatform" &&
        isAiPlatformError(error)
      ) {
        logger.warn(
          { err: error, workspaceId },
          "[summarizer] AI Platform could not summarize, trying the next model",
        )
        startIndex = preferred.index + 1
        continue
      }
      logger.error(
        { err: error, workspaceId, provider: providerResult.provider },
        "[summarizer] Failed to generate summary",
      )
      return existingSummary || ""
    }
  }
}

function buildSummaryPrompt(
  messages: Array<{ role: string; content: unknown }>,
  existingSummary: string | undefined,
): string {
  const messagesToSummarize = messages
    .map((m) => {
      const content =
        typeof m.content === "string" ? m.content : JSON.stringify(m.content)
      return `${m.role}: ${content}`
    })
    .join("\n")

  return existingSummary
    ? [
        helpTexts.summarizer.previousSummary(existingSummary),
        helpTexts.summarizer.latestMessages,
        messagesToSummarize,
        helpTexts.summarizer.updateSummaryPrompt,
      ].join("\n\n")
    : [
        helpTexts.summarizer.conversationHistory,
        messagesToSummarize,
        helpTexts.summarizer.newSummaryPrompt,
      ].join("\n\n")
}

async function generateSummary(
  aiModel: LanguageModel,
  prompt: string,
): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), aiTimeouts.aiStep)

  try {
    const { text } = await generateText({
      model: aiModel,
      prompt,
      maxOutputTokens: 500,
      temperature: 0.3,
      abortSignal: controller.signal,
    })

    let finalSummary = text.trim()

    // Compression if too long
    if (finalSummary.length > MAX_SUMMARY_LENGTH) {
      const { text: compressedText } = await generateText({
        model: aiModel,
        prompt: helpTexts.summarizer.shortenPrompt(finalSummary),
        maxOutputTokens: 400,
        temperature: 0.2,
        abortSignal: controller.signal,
      })
      finalSummary = compressedText.trim()
    }

    return finalSummary
  } finally {
    clearTimeout(timeoutId)
  }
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

/** The first usable model of the agent's chain from `startIndex`, with its index. */
async function resolvePreferredProviderResult(props: {
  preferredModels?: AIAgentProviderModels
  workspaceId: string
  startIndex: number
}): Promise<{ result: ProviderResult; index: number } | null> {
  const { preferredModels, workspaceId } = props
  if (!preferredModels?.length) {
    return null
  }

  for (const [index, preferredModel] of preferredModels.entries()) {
    if (index < props.startIndex) {
      continue
    }
    const result = await resolveChainEntry(preferredModel, workspaceId)
    if (result) {
      return { result, index }
    }
  }

  return null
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
        modelId: platform.modelId,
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

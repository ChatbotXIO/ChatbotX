import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { generateText, Output } from "ai"
import { z } from "zod"
import { aiTimeouts } from "../../constants"
import { logger } from "../../logger"
import { aiProviderLabels } from "../../models/post-ai-catalog"
import {
  type AIByokProvider,
  type AIProvider,
  byokAiProviders,
} from "../../schemas/ai-model"
import { createAIModelInstance, getAIIntegrationInDB } from "../factory"
import { createPlatformLanguageModel } from "../platform/language-model"

/**
 * Excludes `openaiCompatible` (no fixed provider label for the picker); does
 * not check auto-reply scoping — a connection used only for auto-reply is
 * still a valid summarization provider.
 */

export type CallSummaryProviderOption = {
  /** Integration row id or the stable aiPlatform identifier. */
  id: string
  provider: AIProvider
  label: string
}

/** Mirrors `defaultAIModels` (`packages/flow-config/src/steps/ai-generate-text.ts`) — kept as an independent copy since this feature has no flow-step context to read a model choice from. */
const DEFAULT_SUMMARY_MODELS: Record<AIByokProvider, string> = {
  openai: "gpt-5.4-mini",
  gemini: "gemini-3.5-flash",
  claude: "claude-sonnet-4-6",
  deepseek: "deepseek-flash",
  openrouter: "openai/gpt-5.4-mini",
  muse: "muse-spark-1.3",
}

export async function listConnectedCallSummaryProviders(
  workspaceId: string,
): Promise<CallSummaryProviderOption[]> {
  const results = await Promise.all(
    byokAiProviders.options.map(async (provider) => {
      const integration = await getAIIntegrationInDB({ workspaceId, provider })
      return integration
        ? { id: integration.id, provider, label: aiProviderLabels[provider] }
        : null
    }),
  )
  const options: CallSummaryProviderOption[] = results.filter(
    (result) => result !== null,
  )
  const status = await aiPlatformWorkspaceService.getStatus({ workspaceId })
  if (status.enabled && status.available && status.defaultModels.chat) {
    options.push({
      id: "aiPlatform",
      provider: "aiPlatform",
      label: aiProviderLabels.aiPlatform,
    })
  }
  return options
}

export type CallSummaryResult = {
  summary: string
  keyPoints?: string[]
  actionItems?: string[]
}

/**
 * `.nullable()` rather than `.optional()`: OpenAI structured outputs run in
 * strict mode by default and require every property to be listed as
 * required, so an optional field makes OpenAI reject the whole schema
 * (`invalid_json_schema`). `null` is the documented way to let the model say
 * "none" — see the AI SDK's OpenAI provider notes on strict structured
 * outputs. It is normalised back to an absent field before returning.
 */
const callSummarySchema = z.object({
  summary: z.string(),
  keyPoints: z.array(z.string()).nullable(),
  actionItems: z.array(z.string()).nullable(),
})

/** Thrown when the caller-selected provider is not (or no longer) connected. */
export class CallSummaryProviderNotConnectedError extends Error {
  constructor(provider: string) {
    super(`call-summary-provider-not-connected: ${provider}`)
    this.name = "CallSummaryProviderNotConnectedError"
  }
}

async function summaryModel(workspaceId: string, provider: AIProvider) {
  if (provider === "aiPlatform") {
    return (
      await createPlatformLanguageModel({ workspaceId, capability: "chat" })
    ).model
  }
  const integration = await getAIIntegrationInDB({ workspaceId, provider })
  if (!integration) {
    throw new CallSummaryProviderNotConnectedError(provider)
  }
  return createAIModelInstance({
    model: integration,
    provider,
    modelId: DEFAULT_SUMMARY_MODELS[provider],
  })
}

export async function generateCallSummary(props: {
  workspaceId: string
  provider: AIProvider
  transcriptText: string
}): Promise<CallSummaryResult> {
  const { workspaceId, provider, transcriptText } = props
  const aiModel = await summaryModel(workspaceId, provider)

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), aiTimeouts.aiStep)

  try {
    const { output: summary } = await generateText({
      model: aiModel,
      output: Output.object({ schema: callSummarySchema }),
      prompt: [
        "Summarize the following phone call transcript for a customer support agent.",
        "Provide a concise summary, a short list of key discussion points, and any concrete action items.",
        "If the transcript has no clear key points or action items, return null for that field rather than inventing one.",
        "",
        transcriptText,
      ].join("\n"),
      abortSignal: controller.signal,
    })
    if (!summary.summary.trim()) {
      throw new Error("Empty call summary")
    }
    return {
      summary: summary.summary,
      ...(summary.keyPoints ? { keyPoints: summary.keyPoints } : {}),
      ...(summary.actionItems ? { actionItems: summary.actionItems } : {}),
    }
  } catch (error) {
    logger.error(
      { workspaceId, provider },
      "[call-summarizer] Failed to generate call summary",
    )
    throw error
  } finally {
    clearTimeout(timeoutId)
  }
}

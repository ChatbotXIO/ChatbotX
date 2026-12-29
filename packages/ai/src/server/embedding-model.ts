import { createGoogle } from "@ai-sdk/google"
import { createOpenAI } from "@ai-sdk/openai"
import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import {
  aiPlatformCreditService,
  isAiPlatformError,
} from "@chatbotx.io/business/ai-platform/runtime"
import { db } from "@chatbotx.io/database/client"
import {
  embeddingModelKey,
  embeddingModelOf,
  type PlatformAiEmbeddingProvider,
} from "@chatbotx.io/database/partials"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import type { EmbeddingModel } from "ai"
import { aiProviderLabels } from "../models/post-ai-catalog"
import { createOwnKeyFetch } from "./own-key-fetch"
import { createPlatformEmbeddingModel } from "./platform/embedding"

export { embeddingModelKey } from "@chatbotx.io/database/partials"

export type EmbeddingProvider = PlatformAiEmbeddingProvider

/**
 * The workspace has no usable embedding provider: none is connected, the
 * connected one has no usable key, or its AI Platform cannot embed. Permanent
 * until the workspace changes its integrations, unlike a database or network
 * failure while resolving.
 */
export class EmbeddingProviderNotConfiguredError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "EmbeddingProviderNotConfiguredError"
  }
}

export type ResolvedEmbeddingModel = {
  model: EmbeddingModel
  modelId: string
  /** The real provider (an AI Platform model reports OpenAI or Gemini). */
  provider: EmbeddingProvider
  /** `provider:model`, stored as `embeddingModelKey` with the vectors. */
  modelKey: string
  /** `aiPlatform` = every call spends the owner's AI credits. */
  source: "own" | "aiPlatform"
}

const ownEmbeddingModel = async (
  workspaceId: string,
  provider: EmbeddingProvider,
): Promise<ResolvedEmbeddingModel> => {
  const integration =
    provider === "openai"
      ? await db.query.integrationOpenaiModel.findFirst({
          where: { workspaceId },
        })
      : await db.query.integrationGeminiModel.findFirst({
          where: { workspaceId },
        })
  const authParsed = secretTextAuthSchema.safeParse(integration?.auth)
  if (!(authParsed.success && authParsed.data.secretText)) {
    throw new EmbeddingProviderNotConfiguredError(
      `Invalid ${provider === "openai" ? "OpenAI" : "Gemini"} integration auth configuration`,
    )
  }
  const apiKey = authParsed.data.secretText
  const fetch = createOwnKeyFetch({
    keyId: provider,
    keyName: aiProviderLabels[provider],
    workspaceId,
  })
  const modelId = embeddingModelOf[provider]
  return {
    model:
      provider === "openai"
        ? createOpenAI({ apiKey, fetch }).embedding(modelId)
        : createGoogle({ apiKey, fetch }).embedding(modelId),
    modelId,
    provider,
    modelKey: embeddingModelKey(provider, modelId),
    source: "own",
  }
}

/**
 * The embedding model of a workspace, on the decision every gate shares
 * (`aiPlatformWorkspaceService.getEmbeddingAvailability`): its own OpenAI key,
 * then its own Gemini key, then the AI Platform (charged in AI credits by the
 * wrapped model). Make one per run.
 *
 * Throws `EmbeddingProviderNotConfiguredError` when nothing can embed (or the
 * AI Platform refuses for good: turned off, key unreadable, provider cannot
 * embed). With `requireCredits`, an AI Platform model whose owner has no
 * credits left throws `AiPlatformError("creditsExhausted")` up front, before
 * any work is queued.
 */
export async function resolveEmbeddingModel(
  workspaceId: string,
  options: { requireCredits?: boolean } = {},
): Promise<ResolvedEmbeddingModel> {
  const availability =
    await aiPlatformWorkspaceService.getEmbeddingAvailability(workspaceId)

  if (availability.kind === "own") {
    return await ownEmbeddingModel(workspaceId, availability.provider)
  }

  if (availability.kind === "aiPlatform") {
    try {
      const platform = await createPlatformEmbeddingModel({
        workspaceId,
        modelId: availability.model,
      })
      if (options.requireCredits) {
        await aiPlatformCreditService.assertCanStart(availability)
      }
      return {
        ...platform,
        modelKey: embeddingModelKey(platform.provider, platform.modelId),
        source: "aiPlatform",
      }
    } catch (error) {
      if (isAiPlatformError(error) && error.reason !== "creditsExhausted") {
        throw new EmbeddingProviderNotConfiguredError(error.message, {
          cause: error,
        })
      }
      throw error
    }
  }

  throw new EmbeddingProviderNotConfiguredError(
    "No embedding provider configured. AI file embeddings require an OpenAI or Gemini integration, or AI Platform with an OpenAI or Gemini provider. DeepSeek, Claude and Muse do not support embedding models.",
  )
}

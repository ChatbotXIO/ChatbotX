import { findApiCallError } from "@chatbotx.io/ai"
import type { ResolvedEmbeddingModel } from "@chatbotx.io/ai/server"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { logProviderError } from "@chatbotx.io/business/error-log"
import { embed } from "ai"
import {
  aiErrorLogProvider,
  aiProviderRefusalMessage,
} from "../../integration/handlers/shared/ai-error-log-provider"
import { logger } from "../../lib/logger"
import {
  EmbeddingProviderNotConfiguredError,
  resolveEmbeddingModel,
} from "./embedding-model"

// Only retry before a vector is returned. A storage failure must not
// dispatch a second paid invocation.
export async function embedChunk(input: {
  workspaceId: string
  embeddingId: string
  modelKey: string
  content: string
  signal: AbortSignal
  markFailed: () => Promise<unknown>
  markFailedOnExhaustion?: boolean
}) {
  const { workspaceId, embeddingId, signal, markFailed } = input
  let resolved: ResolvedEmbeddingModel
  try {
    resolved = await resolveEmbeddingModel(workspaceId)
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    if (
      error instanceof EmbeddingProviderNotConfiguredError ||
      isAiPlatformError(error)
    ) {
      await markFailed()
      return null
    }
    // Resolution reads workspace configuration before any provider call.
    if (input.markFailedOnExhaustion) {
      await markFailed()
    }
    throw error
  }
  if (signal.aborted) {
    return null
  }
  if (resolved.modelKey !== input.modelKey) {
    await markFailed()
    return null
  }
  try {
    const { embedding } = await embed({
      model: resolved.model,
      value: input.content,
      abortSignal: signal,
      maxRetries: 0,
      providerOptions: { google: { outputDimensionality: 1536 } },
    })
    return { embedding: embedding as number[], source: resolved.source }
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    if (isAiPlatformError(error)) {
      if (error.reason === "callReplayed") {
        return null
      }
      if (error.reason === "platformBusy") {
        throw error
      }
      await markFailed()
      return null
    }

    const api = findApiCallError(error)
    const statusCode = api?.statusCode
    const refusal = aiProviderRefusalMessage(error)
    if (refusal) {
      if (resolved.source === "own") {
        await logProviderError({
          provider: aiErrorLogProvider(resolved.provider),
          workspaceId,
          httpCode: statusCode?.toString(),
          error: refusal,
        })
      }
    } else if (
      api?.isRetryable ||
      (error instanceof Error && error.name === "TimeoutError")
    ) {
      if (input.markFailedOnExhaustion) {
        await markFailed()
      }
      // BullMQ persists and logs this error. Never attach the SDK payload.
      throw new Error(
        statusCode
          ? `Embedding request failed (HTTP ${statusCode})`
          : "Embedding provider unavailable",
      )
    } else {
      logger.error(
        { embeddingId, source: resolved.source, statusCode },
        "Failed to embed chunk",
      )
    }
    await markFailed()
    return null
  }
}

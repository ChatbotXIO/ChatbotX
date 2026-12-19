import { AiPlatformError } from "@chatbotx.io/business/ai-platform/runtime"
import type { PlatformAiEmbeddingProvider } from "@chatbotx.io/database/partials"
import {
  type EmbeddingModel,
  type EmbeddingModelMiddleware,
  wrapEmbeddingModel,
} from "ai"
import { logger } from "../../logger"
import { normalizeAIModelId } from "../factory"
import type { PlatformErrorContext } from "./error-mask"
import { platformProviderOf, resolvePlatformRun } from "./language-model"
import { createPlatformCallGuard, type PlatformBilling } from "./middleware"

/**
 * The width of the `embedding` vector columns (`AIEmbedding`,
 * `AIConversationEmbedding`). Callers ask Gemini for it
 * (`google: { outputDimensionality: 1536 }`); OpenAI's ada-002 has it.
 */
export const PLATFORM_EMBEDDING_DIMENSIONS = 1536

/**
 * Charges an AI Platform embedding model: credits are checked before the
 * first call of the run, every successful call is charged by the input tokens
 * the provider reported (`embedding` pricing), a failed call is never
 * charged, errors are masked. A vector that is not
 * `PLATFORM_EMBEDDING_DIMENSIONS` wide could not be stored: the call fails
 * with `AiPlatformError` and is not charged.
 */
export const createPlatformEmbeddingMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): EmbeddingModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  return {
    specificationVersion: "v4",
    wrapEmbed: async ({ doEmbed }) => {
      await guard.ensureCanStart()
      let result: Awaited<ReturnType<typeof doEmbed>>
      try {
        result = await doEmbed()
      } catch (error) {
        throw guard.mask(error)
      }
      const wrong = result.embeddings.find(
        (embedding) => embedding.length !== PLATFORM_EMBEDDING_DIMENSIONS,
      )
      if (wrong) {
        logger.error(
          {
            action: "aiPlatform.embedding",
            ...props.context,
            dimensions: wrong.length,
            expected: PLATFORM_EMBEDDING_DIMENSIONS,
          },
          "AI Platform embedding has the wrong dimensions; not stored, not charged",
        )
        throw new AiPlatformError(
          "capabilityUnavailable",
          `The AI Platform embedding model returned ${wrong.length} dimensions; ${PLATFORM_EMBEDDING_DIMENSIONS} are required.`,
        )
      }
      await guard.charge({ inputTokens: result.usage?.tokens })
      return result
    },
  }
}

export type PlatformEmbeddingModel = {
  /** The provider embedding model wrapped with the credit middleware. */
  model: EmbeddingModel
  modelId: string
  provider: PlatformAiEmbeddingProvider
}

/**
 * The embedding model of one AI Platform run (embedding a file's chunk, a
 * conversation source's chunk, or a search query). Throws `AiPlatformError`
 * as `resolvePlatformRun` does, and `capabilityUnavailable` when the active
 * provider cannot embed (Claude, DeepSeek) or has no embedding model enabled.
 */
export const createPlatformEmbeddingModel = async (props: {
  workspaceId: string
  /** `""` / `undefined` = the provider's embedding model. */
  modelId?: string
}): Promise<PlatformEmbeddingModel> => {
  const { grant, modelId, billing, context } = await resolvePlatformRun({
    ...props,
    capability: "embedding",
  })
  const provider = platformProviderOf(grant)
  if (
    !(
      (grant.provider === "openai" || grant.provider === "gemini") &&
      "embedding" in provider
    )
  ) {
    throw new AiPlatformError("capabilityUnavailable")
  }
  const baseModel = provider.embedding(
    normalizeAIModelId(grant.provider, modelId),
  )

  return {
    model: wrapEmbeddingModel({
      model: baseModel,
      middleware: createPlatformEmbeddingMiddleware({ billing, context }),
    }),
    modelId,
    provider: grant.provider,
  }
}

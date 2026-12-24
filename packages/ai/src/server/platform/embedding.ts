import {
  AiPlatformError,
  providerModelKey,
} from "@chatbotx.io/business/ai-platform/runtime"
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
import {
  boundedSignal,
  createPlatformCallGuard,
  type PlatformBilling,
  requireWithinLimit,
  responseEvidence,
  runPlatformCall,
} from "./middleware"

/**
 * The width of the `embedding` vector columns (`AIEmbedding`,
 * `AIConversationEmbedding`). Callers ask Gemini for it
 * (`google: { outputDimensionality: 1536 }`); OpenAI's ada-002 has it.
 */
export const PLATFORM_EMBEDDING_DIMENSIONS = 1536

/** Provider usage is settled before validating the vector for storage. */
export const createPlatformEmbeddingMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): EmbeddingModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  return {
    specificationVersion: "v4",
    transformParams: ({ params }) => {
      requireWithinLimit(
        params.values.length <= 100 &&
          params.values.every((v) => Buffer.byteLength(v) <= 8192) &&
          params.values.reduce((sum, v) => sum + Buffer.byteLength(v), 0) <=
            65_536,
      )
      return Promise.resolve({
        ...params,
        abortSignal: boundedSignal(params.abortSignal),
      })
    },
    wrapEmbed: async ({ doEmbed, params }) => {
      const result = await runPlatformCall(
        guard,
        params.abortSignal ?? boundedSignal(),
        doEmbed,
        (r) => ({
          usage: { inputTokens: r.usage?.tokens },
          providerOutcome: "completed",
          businessOutcome:
            r.embeddings.length !== params.values.length ||
            r.embeddings.some((v) => v.length !== PLATFORM_EMBEDDING_DIMENSIONS)
              ? "invalidVector"
              : undefined,
          ...responseEvidence(r.response),
        }),
      )
      const wrong = result.embeddings.find(
        (embedding) => embedding.length !== PLATFORM_EMBEDDING_DIMENSIONS,
      )
      if (wrong || result.embeddings.length !== params.values.length) {
        logger.error(
          {
            action: "aiPlatform.embedding",
            ...props.context,
            dimensions: wrong?.length ?? 0,
            expected: PLATFORM_EMBEDDING_DIMENSIONS,
          },
          "AI Platform embedding has the wrong dimensions; not stored",
        )
        throw new AiPlatformError(
          "capabilityUnavailable",
          `The AI Platform embedding model returned ${wrong?.length ?? 0} dimensions; ${PLATFORM_EMBEDDING_DIMENSIONS} are required.`,
        )
      }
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
    normalizeAIModelId(
      grant.provider,
      providerModelKey(grant.modelEntries, modelId),
    ),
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

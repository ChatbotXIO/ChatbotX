import {
  AiPlatformError,
  providerModelKey,
} from "@chatbotx.io/business/ai-platform/runtime"
import {
  embeddingModelOf,
  type PlatformAiEmbeddingProvider,
} from "@chatbotx.io/database/partials"
import {
  type EmbeddingModel,
  type EmbeddingModelMiddleware,
  wrapEmbeddingModel,
} from "ai"
import { z } from "zod"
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

const geminiUsage = z.object({
  usageMetadata: z.object({ promptTokenCount: z.number().int().nonnegative() }),
})

// countTokens sees the entire input, even if embedContent truncated it.
// Beyond the model's input limit we cannot verify the billable count.
const geminiCount = z.object({ totalTokens: z.number().int().min(0).max(2048) })

async function countGeminiInputs(
  apiKey: string,
  values: string[],
  signal: AbortSignal,
) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${embeddingModelOf.gemini}:countTokens`
  const countSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  // Each batch entry is embedded independently. Joining the texts can change
  // token boundaries, so count the exact parts sent for each vector.
  const count = async (text: string) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text }] }] }),
      redirect: "error",
      cache: "no-store",
      signal: countSignal,
    })
    if (!response.ok) {
      throw new Error("Gemini token count unavailable")
    }
    return geminiCount.parse(await response.json()).totalTokens
  }
  try {
    let total = 0
    const concurrency = 4
    for (let i = 0; i < values.length; i += concurrency) {
      const counts = await Promise.all(
        values.slice(i, i + concurrency).map(count),
      )
      total += counts.reduce((sum, tokens) => sum + tokens, 0)
    }
    return total
  } catch {
    // Settle as missingUsage. Never retry a successful embedding or bill a
    // partial batch when a measurement fails.
    return
  }
}

/** Provider usage is settled before validating the vector for storage. */
export const createPlatformEmbeddingMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
  geminiCountKey?: string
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
      const signal = params.abortSignal ?? boundedSignal()
      const result = await runPlatformCall(
        guard,
        signal,
        async () => {
          const response = await doEmbed()
          if (response.usage?.tokens !== undefined || !props.geminiCountKey) {
            return response
          }
          const raw = geminiUsage.safeParse(response.response?.body)
          const tokens = raw.success
            ? raw.data.usageMetadata.promptTokenCount
            : await countGeminiInputs(
                props.geminiCountKey,
                params.values,
                signal,
              )
          return tokens === undefined
            ? response
            : { ...response, usage: { tokens } }
        },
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
  const providerModel = normalizeAIModelId(
    grant.provider,
    providerModelKey(grant.modelEntries, modelId),
  )
  const pricing = grant.models.find((entry) => entry.model === modelId)?.pricing
  const geminiCountKey =
    grant.provider === "gemini" &&
    providerModel === embeddingModelOf.gemini &&
    !grant.free &&
    pricing?.type === "embedding" &&
    pricing.inputMicroUsdPer1M > 0
      ? grant.apiKey
      : undefined

  return {
    model: wrapEmbeddingModel({
      model: provider.embedding(providerModel),
      middleware: createPlatformEmbeddingMiddleware({
        billing,
        context,
        geminiCountKey,
      }),
    }),
    modelId,
    provider: grant.provider,
  }
}

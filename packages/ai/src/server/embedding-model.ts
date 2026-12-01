import type { AiPlatformUnavailableReason } from "@chatbotx.io/business/ai-platform-credential"
import { knowledgeEmbeddingModelByProvider } from "@chatbotx.io/database/partials"
import type { EmbeddingModel } from "ai"
import { createAIProviderInstance } from "./factory"
import { resolveRuntimeAIIntegration } from "./runtime-integration"

export type EmbeddingProvider = "openai" | "gemini"

/**
 * The workspace has no usable embedding provider: none is connected, the
 * connected one has no usable key, or it runs on a platform key that is
 * unavailable (`reason`). Permanent until the workspace or the platform admin
 * changes something, unlike a database or network failure while resolving.
 */
export class EmbeddingProviderNotConfiguredError extends Error {
  readonly reason?: AiPlatformUnavailableReason

  constructor(message: string, reason?: AiPlatformUnavailableReason) {
    super(message)
    this.name = "EmbeddingProviderNotConfiguredError"
    this.reason = reason
  }
}

export type ResolvedEmbeddingModel = {
  model: EmbeddingModel
  modelId: string
  provider: EmbeddingProvider
}

/**
 * Picks the embedding provider by which row exists — OpenAI when the workspace
 * has an OpenAI row, else Gemini — never by which one is available right now.
 * Both write 1536-dim vectors into the same column and search does not filter
 * by model, so falling back to Gemini while an OpenAI platform key is off
 * would silently mix two vector spaces. An unavailable platform key is a hard
 * `EmbeddingProviderNotConfiguredError` with its reason instead.
 */
export async function resolveEmbeddingModel(
  workspaceId: string,
): Promise<ResolvedEmbeddingModel> {
  for (const provider of ["openai", "gemini"] as const) {
    const resolution = await resolveRuntimeAIIntegration({
      workspaceId,
      provider,
    })
    if (resolution.status === "missing") {
      continue
    }
    if (resolution.status === "unavailable") {
      throw new EmbeddingProviderNotConfiguredError(
        `The platform ${provider} key is unavailable (${resolution.reason})`,
        resolution.reason,
      )
    }
    const modelId: string = knowledgeEmbeddingModelByProvider[provider]
    let instance: ReturnType<typeof createAIProviderInstance>
    try {
      instance = createAIProviderInstance({
        model: resolution.integration,
        provider,
        call: { model: modelId, capability: "embedding" },
      })
    } catch {
      throw new EmbeddingProviderNotConfiguredError(
        `Invalid ${provider === "openai" ? "OpenAI" : "Gemini"} integration auth configuration`,
      )
    }
    if (!("embedding" in instance)) {
      throw new EmbeddingProviderNotConfiguredError(
        `${provider} does not support embedding models`,
      )
    }
    return {
      model: instance.embedding(modelId) as EmbeddingModel,
      modelId,
      provider,
    }
  }

  throw new EmbeddingProviderNotConfiguredError(
    "No embedding provider configured. AI file embeddings require OpenAI or Gemini integration. DeepSeek, Claude and Muse do not support embedding models.",
  )
}

import type { AIConversationSourceStatus } from "@chatbotx.io/database/partials"
import {
  type AiConversationSourceModel,
  createConversationEmbeddingRepository,
  createConversationSourceRepository,
  type EmbeddingChunkInput,
} from "@chatbotx.io/database/repositories"
import { createId } from "@chatbotx.io/utils"
import { AIJobAction, aiAgentQueue } from "@chatbotx.io/worker-config"
import { aiPlatformCreditService } from "../ai-platform/credit-service"
import { isAiPlatformError } from "../ai-platform/types"
import { aiPlatformWorkspaceService } from "../ai-platform/workspace-service"

const reindexRequired = "embeddingReindexRequired"
const scopeOf = (source: AiConversationSourceModel) => ({
  sourceId: source.id,
  conversationId: source.conversationId,
  workspaceId: source.workspaceId,
  modelKey: source.embeddingModelKey,
})

async function enqueue(rows: { id: string }[], attempt = "initial") {
  if (!rows.length) {
    return
  }
  await aiAgentQueue.addBulk(
    rows.map(({ id }) => ({
      name: AIJobAction.processConversationSourceEmbedding,
      data: {
        type: AIJobAction.processConversationSourceEmbedding,
        data: { conversationEmbeddingId: id },
      },
      opts: { jobId: `conversation-embedding-${id}-${attempt}` },
    })),
  )
}

class ConversationEmbeddingService {
  findSource(id: string) {
    return createConversationSourceRepository().findByIdWithAttachment(id)
  }
  findPending(id: string) {
    return createConversationEmbeddingRepository().findPending(id)
  }
  finish(
    ...params: Parameters<
      ReturnType<typeof createConversationEmbeddingRepository>["finish"]
    >
  ) {
    return createConversationEmbeddingRepository().finish(...params)
  }

  failExtraction(source: AiConversationSourceModel, message: string) {
    return createConversationSourceRepository().update(
      source.id,
      { status: "error", errorMessage: message },
      source,
    )
  }

  async index(
    source: AiConversationSourceModel,
    input: {
      contentHash: string
      summary: string
      metadata: Record<string, unknown>
      chunks: EmbeddingChunkInput[]
    },
  ) {
    const availability =
      await aiPlatformWorkspaceService.getEmbeddingAvailability(
        source.workspaceId,
      )
    if (availability.kind === "none") {
      throw new Error("No embedding provider")
    }
    if (availability.kind === "aiPlatform") {
      await aiPlatformCreditService.assertCanStart(availability)
    }
    const scope = scopeOf(source)
    // Redeliveries from before this release may still point at a partially
    // embedded source. Never infer the original model from today's settings.
    const progress =
      await createConversationEmbeddingRepository().progress(scope)
    if (
      progress?.total &&
      (!scope.modelKey || scope.modelKey === availability.modelKey)
    ) {
      await createConversationSourceRepository().update(
        source.id,
        progress.missing
          ? {
              status: scope.modelKey ? "processing" : "error",
              errorMessage: scope.modelKey ? null : reindexRequired,
            }
          : { status: "success", errorMessage: null },
        source,
      )
      return
    }
    const rows = await createConversationEmbeddingRepository().replaceForSource(
      {
        ...scope,
        ...input,
        expectedUpdatedAt: source.updatedAt,
        modelKey: availability.modelKey,
      },
    )
    await enqueue(rows)
  }

  /** Return pending only for a full extraction. Failed or abandoned chunks
   * on the same model are resumed in place, even on legacy success rows. */
  async prepare(
    source: AiConversationSourceModel,
  ): Promise<AiConversationSourceModel> {
    if (source.errorMessage === reindexRequired) {
      return source
    }
    const scope = scopeOf(source)
    const progress =
      await createConversationEmbeddingRepository().progress(scope)
    const setStatus = async (
      status: AIConversationSourceStatus,
      errorMessage: string | null = null,
    ) =>
      (await createConversationSourceRepository().update(
        source.id,
        { status, errorMessage },
        source,
      )) ?? source
    if (!progress?.total) {
      if (source.status === "pending") {
        return source
      }
      if (Date.now() - source.updatedAt.getTime() < 300_000) {
        return source
      }
      return setStatus("pending")
    }
    if (!scope.modelKey) {
      if (progress.missing) {
        return setStatus("error", reindexRequired)
      }
      return source.status === "success" ? source : setStatus("success")
    }
    const availability =
      await aiPlatformWorkspaceService.getEmbeddingAvailability(
        source.workspaceId,
      )
    if (availability.kind === "none") {
      return source
    }
    const changed = scope.modelKey !== availability.modelKey
    if (!(changed || progress.missing)) {
      return source.status === "success" ? source : setStatus("success")
    }
    if (!(changed || progress.stale)) {
      return source.status === "success" ? setStatus("processing") : source
    }
    if (availability.kind === "aiPlatform") {
      try {
        await aiPlatformCreditService.assertCanStart(availability)
      } catch (error) {
        if (isAiPlatformError(error) && error.reason === "creditsExhausted") {
          return source
        }
        throw error
      }
    }
    if (changed) {
      return source.status === "pending" ? source : setStatus("pending")
    }
    if (source.status === "pending") {
      return setStatus("processing")
    }
    const rows =
      await createConversationEmbeddingRepository().claimMissing(scope)
    await enqueue(rows, createId())
    return rows.length ? { ...source, status: "processing" } : source
  }
}
export const conversationEmbeddingService = new ConversationEmbeddingService()

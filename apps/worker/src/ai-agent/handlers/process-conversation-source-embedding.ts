import { db, eq, findOrFail } from "@chatbotx.io/database/client"
import { aiEmbeddingStatuses } from "@chatbotx.io/database/partials"
import { createConversationEmbeddingRepository } from "@chatbotx.io/database/repositories"
import { aiConversationEmbeddingModel } from "@chatbotx.io/database/schema"
import type { AIJobProcessConversationSourceEmbedding } from "@chatbotx.io/worker-config"
import { embed } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { resolveEmbeddingModel } from "../../ai-agent/lib/embedding-model"
import { logger } from "../../lib/logger"

const embeddingRepo = createConversationEmbeddingRepository()

export async function processConversationSourceEmbedding(
  data: AIJobProcessConversationSourceEmbedding["data"],
) {
  const embeddingItem = await findOrFail({
    table: aiConversationEmbeddingModel,
    where: {
      id: data.conversationEmbeddingId,
    },
    message: "AI conversation embedding not found",
  })

  if (
    embeddingItem.status !== aiEmbeddingStatuses.enum.pending &&
    embeddingItem.status !== aiEmbeddingStatuses.enum.processing
  ) {
    return
  }

  await db
    .update(aiConversationEmbeddingModel)
    .set({
      status: aiEmbeddingStatuses.enum.processing,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(aiConversationEmbeddingModel.id, embeddingItem.id))

  try {
    const resolved = await resolveEmbeddingModel(embeddingItem.workspaceId)

    const { embedding } = await embed({
      model: resolved.model,
      value: embeddingItem.content,
      providerOptions: {
        google: { outputDimensionality: 1536 },
      },
    })

    // Stored only while the source is pinned to this model. Reprocessing a
    // source replaces every chunk row, so a mismatch here means the
    // workspace changed model under this job: the chunk is marked `error`
    // and the context source re-processes the source on its next read.
    const saved = await embeddingRepo.saveEmbedding({
      id: embeddingItem.id,
      workspaceId: embeddingItem.workspaceId,
      embedding: embedding as number[],
      modelKey: resolved.modelKey,
    })
    if (!saved) {
      logger.warn(
        {
          conversationEmbeddingId: embeddingItem.id,
          sourceId: embeddingItem.sourceId,
          modelKey: resolved.modelKey,
        },
        "[ai-agent] conversation source is pinned to another embedding model, vector not stored",
      )
      await embeddingRepo.markEmbeddingFailed({
        id: embeddingItem.id,
        workspaceId: embeddingItem.workspaceId,
        errorMessage: "Embedding model changed while embedding",
      })
    }
  } catch (error) {
    const normalizedError = normalizeError(error)
    logger.error(
      {
        err: normalizedError,
        conversationEmbeddingId: embeddingItem.id,
        sourceId: embeddingItem.sourceId,
      },
      "[ai-agent] processConversationSourceEmbedding failed",
    )

    await db
      .update(aiConversationEmbeddingModel)
      .set({
        status: aiEmbeddingStatuses.enum.error,
        errorMessage:
          normalizedError.message ||
          "Failed to generate conversation source embedding",
        updatedAt: new Date(),
      })
      .where(eq(aiConversationEmbeddingModel.id, embeddingItem.id))
  }
}

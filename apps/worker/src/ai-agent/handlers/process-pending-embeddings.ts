import { isInvalidApiKeyError } from "@chatbotx.io/ai"
import type { EmbeddingProvider } from "@chatbotx.io/ai/server"
import { aiFileService } from "@chatbotx.io/business"
import { logProviderError } from "@chatbotx.io/business/error-log"
import { db, eq, findOrFail } from "@chatbotx.io/database/client"
import { aiEmbeddingStatuses } from "@chatbotx.io/database/partials"
import { aiEmbeddingModel } from "@chatbotx.io/database/schema"
import type { AIJobProcessPendingEmbedding } from "@chatbotx.io/worker-config"
import { embed } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { resolveEmbeddingModel } from "../../ai-agent/lib/embedding-model"
import { aiErrorLogProvider } from "../../integration/handlers/shared/ai-error-log-provider"
import { logger } from "../../lib/logger"

export async function processPendingEmbedding(
  data: AIJobProcessPendingEmbedding["data"],
) {
  const aiEmbedding = await findOrFail({
    table: aiEmbeddingModel,
    where: {
      id: data.aiEmbeddingId,
    },
    message: "AI embedding not found",
  })
  // A reindex that starts while chunks are still pending enqueues them again;
  // the duplicate job has nothing left to do.
  if (aiEmbedding.status === aiEmbeddingStatuses.enum.success) {
    return
  }
  if (aiEmbedding.status !== "pending" && aiEmbedding.status !== "processing") {
    throw new Error("AI embedding is processing or already processed")
  }

  let provider: EmbeddingProvider | undefined
  try {
    const resolved = await resolveEmbeddingModel(aiEmbedding.workspaceId)
    provider = resolved.provider

    const { embedding } = await embed({
      model: resolved.model,
      value: aiEmbedding.content,
      providerOptions: {
        google: { outputDimensionality: 1536 },
      },
    })

    await db
      .update(aiEmbeddingModel)
      .set({
        embedding: embedding as number[],
        updatedAt: new Date(),
        status: aiEmbeddingStatuses.enum.success,
      })
      .where(eq(aiEmbeddingModel.id, aiEmbedding.id))
  } catch (error) {
    // Log only, never throw: a provider failure (no credits, bad key, outage)
    // must not fail the job, or BullMQ retries it and logs it again per
    // attempt. Mark the chunk `error` instead so its file does not read
    // "processing" for ever; `aiFiles.reindex` puts it back to `pending`.
    if (provider && isInvalidApiKeyError(error)) {
      await logProviderError({
        provider: aiErrorLogProvider(provider),
        workspaceId: aiEmbedding.workspaceId,
        error,
      })
    }

    logger.error(
      { err: normalizeError(error) },
      `processPendingEmbedding item failed for embeddingId: ${aiEmbedding.id}`,
    )

    await aiFileService.markEmbeddingFailed({
      embeddingId: aiEmbedding.id,
      workspaceId: aiEmbedding.workspaceId,
    })
  }
}

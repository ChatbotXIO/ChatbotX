import { aiFileService } from "@chatbotx.io/business"
import {
  AIJobAction,
  type AIJobProcessPendingEmbedding,
  aiAgentQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { embedChunk } from "../lib/embed-chunk"
import {
  CLAIM_RETRY_MS,
  storeEmbeddingResult,
  withEmbeddingClaim,
} from "../lib/embedding-claim"

export function processPendingEmbedding(
  data: AIJobProcessPendingEmbedding["data"],
) {
  const id = data.aiEmbeddingId
  return withEmbeddingClaim(
    `ai-file-embedding:claim:${id}`,
    id,
    (signal) => embedFileChunk(data, signal),
    async () => {
      const retry = data.claimRetry ?? 0
      if (retry >= 2) {
        logger.warn(
          { embeddingId: id },
          "Embedding claim still busy, recovery deferred until next search",
        )
        return
      }
      await aiAgentQueue.add(
        AIJobAction.processPendingEmbedding,
        {
          type: AIJobAction.processPendingEmbedding,
          data: { ...data, claimRetry: retry + 1 },
        },
        {
          delay: CLAIM_RETRY_MS,
          jobId: `file-retry-${id}-${data.runId ?? "legacy"}-${retry}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    },
  )
}

async function embedFileChunk(
  data: AIJobProcessPendingEmbedding["data"],
  signal: AbortSignal,
) {
  const aiEmbedding = await aiFileService.findEmbedding(data.aiEmbeddingId)
  if (
    !(aiEmbedding && ["pending", "processing"].includes(aiEmbedding.status))
  ) {
    return
  }
  const file = await aiFileService.findBy({
    where: { id: aiEmbedding.aiFileId, workspaceId: aiEmbedding.workspaceId },
  })
  if (
    !file ||
    file.processingRun?.id !== data.runId ||
    (data.modelKey && data.modelKey !== file.embeddingModelKey)
  ) {
    return
  }
  const scope = {
    embeddingId: aiEmbedding.id,
    workspaceId: aiEmbedding.workspaceId,
    runId: data.runId,
    modelKey: file.embeddingModelKey ?? undefined,
  }
  if (!file.embeddingModelKey) {
    logger.warn(
      { embeddingId: aiEmbedding.id },
      "Unknown embedding model, manual reindex required",
    )
    await aiFileService.markEmbeddingFailed(scope)
    return
  }
  const result = await embedChunk({
    workspaceId: aiEmbedding.workspaceId,
    embeddingId: aiEmbedding.id,
    modelKey: file.embeddingModelKey,
    content: aiEmbedding.content,
    signal,
    markFailed: () => aiFileService.markEmbeddingFailed(scope),
  })
  if (!result) {
    return
  }
  const modelKey = file.embeddingModelKey
  try {
    await storeEmbeddingResult(signal, result.source, () =>
      aiFileService.saveChunkEmbedding({
        ...scope,
        embedding: result.embedding,
        modelKey,
      }),
    )
  } catch {
    logger.error(
      { embeddingId: aiEmbedding.id, source: result.source },
      "Failed to persist AI file embedding",
    )
    await aiFileService.markEmbeddingFailed(scope)
  }
}

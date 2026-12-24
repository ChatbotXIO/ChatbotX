import { conversationEmbeddingService } from "@chatbotx.io/business"
import {
  AIJobAction,
  type AIJobProcessConversationSourceEmbedding,
  aiAgentQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { embedChunk } from "../lib/embed-chunk"
import {
  CLAIM_RETRY_MS,
  storeEmbeddingResult,
  withEmbeddingClaim,
} from "../lib/embedding-claim"

export function processConversationSourceEmbedding(
  data: AIJobProcessConversationSourceEmbedding["data"],
  finalAttempt = false,
) {
  const id = data.conversationEmbeddingId
  return withEmbeddingClaim(
    `conversation-embedding:claim:${id}`,
    id,
    (signal) => embedConversationChunk(id, signal, finalAttempt),
    async () => {
      const retry = data.claimRetry ?? 0
      if (retry >= 2) {
        logger.warn(
          { embeddingId: id },
          "Conversation embedding claim busy, recovery deferred until next read",
        )
        return
      }
      await aiAgentQueue.add(
        AIJobAction.processConversationSourceEmbedding,
        {
          type: AIJobAction.processConversationSourceEmbedding,
          data: { ...data, claimRetry: retry + 1 },
        },
        {
          delay: CLAIM_RETRY_MS,
          jobId: `conversation-retry-${id}-${retry}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    },
  )
}

async function embedConversationChunk(
  id: string,
  signal: AbortSignal,
  finalAttempt: boolean,
) {
  const row = await conversationEmbeddingService.findPending(id)
  if (!row) {
    return
  }
  const { content, ...scope } = row
  if (!scope.modelKey) {
    await conversationEmbeddingService.finish(scope, {
      errorMessage: "embeddingReindexRequired",
    })
    return
  }
  const result = await embedChunk({
    workspaceId: scope.workspaceId,
    embeddingId: id,
    modelKey: scope.modelKey,
    content,
    signal,
    // Only AI files have an onFailed hook for exhausted jobs.
    markFailedOnExhaustion: finalAttempt,
    markFailed: () =>
      conversationEmbeddingService.finish(scope, {
        errorMessage: "Failed to embed conversation chunk",
      }),
  })
  if (!result) {
    return
  }
  try {
    await storeEmbeddingResult(signal, result.source, () =>
      conversationEmbeddingService.finish(scope, {
        embedding: result.embedding,
      }),
    )
  } catch (err) {
    if (result.source === "own") {
      throw err
    }
    // Keep a paid call out of provider retry. Pending chunks can be
    // recovered by the normal source recovery policy on a later read.
    logger.error(
      { embeddingId: id, sourceId: scope.sourceId },
      "Failed to persist paid conversation embedding",
    )
  }
}

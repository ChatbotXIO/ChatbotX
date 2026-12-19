import { isInvalidApiKeyError } from "@chatbotx.io/ai"
import type { ResolvedEmbeddingModel } from "@chatbotx.io/ai/server"
import { aiFileService } from "@chatbotx.io/business"
import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { logProviderError } from "@chatbotx.io/business/error-log"
import { findOrFail } from "@chatbotx.io/database/client"
import { aiEmbeddingStatuses } from "@chatbotx.io/database/partials"
import { aiEmbeddingModel } from "@chatbotx.io/database/schema"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import type { AIJobProcessPendingEmbedding } from "@chatbotx.io/worker-config"
import { embed } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { resolveEmbeddingModel } from "../../ai-agent/lib/embedding-model"
import { aiErrorLogProvider } from "../../integration/handlers/shared/ai-error-log-provider"
import { logger } from "../../lib/logger"

/**
 * The vector was not stored because the file is pinned to another model than
 * the one this job used. When the file follows the workspace's current model
 * a newer run moved it there and re-queued this chunk: leave the chunk to
 * that run. Otherwise the workspace changed model under a running job: the
 * chunk is marked `error` and the file shows it needs reprocessing.
 */
async function settleModelMismatch(props: {
  aiFileId: string
  embeddingId: string
  workspaceId: string
  usedModelKey: string
}): Promise<void> {
  const [file, availability] = await Promise.all([
    aiFileService.findBy({
      where: { id: props.aiFileId, workspaceId: props.workspaceId },
    }),
    aiPlatformWorkspaceService.getEmbeddingAvailability(props.workspaceId),
  ])
  const currentKey = availability.kind === "none" ? null : availability.modelKey
  logger.warn(
    {
      embeddingId: props.embeddingId,
      aiFileId: props.aiFileId,
      workspaceId: props.workspaceId,
      usedModelKey: props.usedModelKey,
      fileModelKey: file?.embeddingModelKey ?? null,
      currentModelKey: currentKey,
    },
    "processPendingEmbedding: file is pinned to another embedding model, vector not stored",
  )
  if (file && currentKey !== null && file.embeddingModelKey === currentKey) {
    return
  }
  await aiFileService.markEmbeddingFailed({
    embeddingId: props.embeddingId,
    workspaceId: props.workspaceId,
  })
}

/**
 * How long one job holds a chunk. Embedding one chunk takes seconds; if the
 * worker dies the claim expires and BullMQ's stalled-job retry takes it again.
 */
const EMBEDDING_CLAIM_TTL_SECONDS = 120

const embeddingClaimKey = (embeddingId: string) =>
  `ai-file-embedding:claim:${embeddingId}`

/**
 * One job at a time per chunk. A reindex re-queues chunks that are still
 * pending under a new job id (BullMQ keeps old ids), so two jobs of one chunk
 * can run together; each embed call is charged on AI Platform, so the second
 * must not embed. The claim comes before the status read: a job that waited
 * for the claim then sees the first job's `success` and stops. Chunks never
 * take a `processing` status (the run's lease covers the file), so the claim
 * lives in Redis, not in the row.
 */
export async function processPendingEmbedding(
  data: AIJobProcessPendingEmbedding["data"],
) {
  const claimKey = embeddingClaimKey(data.aiEmbeddingId)
  const claimOwner = createId()
  const claimed = await distributedStore.claimKey(
    claimKey,
    claimOwner,
    EMBEDDING_CLAIM_TTL_SECONDS,
  )
  if (!claimed) {
    logger.info(
      { embeddingId: data.aiEmbeddingId },
      "processPendingEmbedding: another job is embedding this chunk, skipped",
    )
    return
  }
  try {
    await embedChunk(data)
  } finally {
    await distributedStore
      .releaseKeyIfOwner(claimKey, claimOwner)
      .catch((error: unknown) => {
        // The claim expires on its own; a failed release only delays a retry.
        logger.warn(
          { err: normalizeError(error), embeddingId: data.aiEmbeddingId },
          "processPendingEmbedding: could not release the chunk claim",
        )
      })
  }
}

async function embedChunk(data: AIJobProcessPendingEmbedding["data"]) {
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

  let resolved: ResolvedEmbeddingModel | undefined
  try {
    resolved = await resolveEmbeddingModel(aiEmbedding.workspaceId)

    const { embedding } = await embed({
      model: resolved.model,
      value: aiEmbedding.content,
      providerOptions: {
        google: { outputDimensionality: 1536 },
      },
    })

    const saved = await aiFileService.saveChunkEmbedding({
      embeddingId: aiEmbedding.id,
      workspaceId: aiEmbedding.workspaceId,
      embedding: embedding as number[],
      modelKey: resolved.modelKey,
    })
    if (!saved) {
      await settleModelMismatch({
        aiFileId: aiEmbedding.aiFileId,
        embeddingId: aiEmbedding.id,
        workspaceId: aiEmbedding.workspaceId,
        usedModelKey: resolved.modelKey,
      })
    }
  } catch (error) {
    // Log only, never throw: a provider failure (no credits, bad key, outage)
    // must not fail the job, or BullMQ retries it and logs it again per
    // attempt. Mark the chunk `error` instead so its file does not read
    // "processing" for ever; `aiFiles.reindex` puts it back to `pending`.
    // A bad AI Platform key is the platform's to fix, never the workspace's
    // integration: it is logged here only.
    if (resolved?.source === "own" && isInvalidApiKeyError(error)) {
      await logProviderError({
        provider: aiErrorLogProvider(resolved.provider),
        workspaceId: aiEmbedding.workspaceId,
        error,
      })
    }

    logger.error(
      { err: normalizeError(error), source: resolved?.source },
      `processPendingEmbedding item failed for embeddingId: ${aiEmbedding.id}`,
    )

    await aiFileService.markEmbeddingFailed({
      embeddingId: aiEmbedding.id,
      workspaceId: aiEmbedding.workspaceId,
    })
  }
}

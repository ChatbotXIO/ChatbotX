import { aiFileService } from "@chatbotx.io/business"
import { createAiFileEmbeddingRepository } from "@chatbotx.io/database/repositories"
import { embed } from "ai"
import { z } from "zod"
import { logger } from "../logger"
import {
  type EmbeddingProvider,
  resolveEmbeddingModel,
} from "./embedding-model"

const REGEX_NUMERIC_ID = /^\d+$/

const similaritySchema = z
  .union([z.number(), z.string()])
  .transform((value, ctx) => {
    const parsed = typeof value === "string" ? Number(value) : value
    if (!Number.isFinite(parsed)) {
      ctx.addIssue({ code: "custom", message: "Invalid similarity" })
      return z.NEVER
    }
    return parsed
  })

const similaritySearchResultSchema = z.object({
  id: z.string(),
  content: z.string(),
  aiFileId: z.string(),
  similarity: similaritySchema,
  // NULL for rows older than the position column.
  chunkIndex: z.number().int().nullable().default(null),
})

export type SimilaritySearchResult = z.infer<
  typeof similaritySearchResultSchema
>

export type FileSearchConfig = {
  workspaceId: string
  selectedFileIds: string[]
  similarityThreshold?: number
  maxResults: number
}

export const embeddingSimilarityThresholds = {
  openai: 0.7,
  gemini: 0.55,
} as const satisfies Record<EmbeddingProvider, number>

async function createQueryEmbedding(query: string, workspaceId: string) {
  const resolvedEmbeddingModel = await resolveEmbeddingModel(workspaceId)
  const { embedding } = await embed({
    model: resolvedEmbeddingModel.model,
    value: query,
    providerOptions: { google: { outputDimensionality: 1536 } },
  })
  return {
    embedding,
    provider: resolvedEmbeddingModel.provider,
    modelId: resolvedEmbeddingModel.modelId,
    modelKey: resolvedEmbeddingModel.modelKey,
  }
}

/**
 * An empty search may only mean the selected files were embedded with another
 * model (the workspace or its AI Platform changed provider): search skips them
 * until they are reprocessed, so the agent finds nothing. Logged so it can be
 * told apart from a real "no match"; only checked when nothing was found, and
 * never fails the search.
 */
async function warnOutdatedFiles(props: {
  workspaceId: string
  fileIds: string[]
  modelKey: string
}): Promise<void> {
  try {
    const outdated =
      await createAiFileEmbeddingRepository().countFilesWithOtherModel(props)
    if (outdated > 0) {
      logger.warn(
        {
          workspaceId: props.workspaceId,
          modelKey: props.modelKey,
          selectedFiles: props.fileIds.length,
          outdatedFiles: outdated,
        },
        "[ai-package] Knowledge search skipped files embedded with another model; reprocess them",
      )
    }
  } catch (error) {
    logger.warn(
      { err: error, workspaceId: props.workspaceId },
      "[ai-package] Could not count files embedded with another model",
    )
  }
}

export async function searchKnowledgeChunks(
  args: { query: string },
  config: FileSearchConfig,
): Promise<{
  matches: Array<
    SimilaritySearchResult & { rank: number; passedThreshold: boolean }
  >
  appliedConfig: {
    provider: EmbeddingProvider
    modelId: string
    /** `provider:model` of the query; files with another key were skipped. */
    modelKey: string
    similarityThreshold: number
    limit: number
  }
  timingsMs: { embed: number; search: number }
}> {
  const embedStartedAt = performance.now()
  const queryEmbedding = await createQueryEmbedding(
    args.query,
    config.workspaceId,
  )
  const embedMs = Math.round(performance.now() - embedStartedAt)
  const numericIds = config.selectedFileIds.filter((id) =>
    REGEX_NUMERIC_ID.test(id),
  )
  const similarityThreshold =
    config.similarityThreshold ??
    embeddingSimilarityThresholds[queryEmbedding.provider]
  const appliedConfig = {
    provider: queryEmbedding.provider,
    modelId: queryEmbedding.modelId,
    modelKey: queryEmbedding.modelKey,
    similarityThreshold,
    limit: config.maxResults,
  }
  if (numericIds.length === 0) {
    return {
      matches: [],
      appliedConfig,
      timingsMs: { embed: embedMs, search: 0 },
    }
  }

  // A successful query embedding proves that this workspace can use the
  // pinned model. Recover failed files even if other files returned matches.
  try {
    await aiFileService.recoverMissingEmbeddings({
      workspaceId: config.workspaceId,
      fileIds: numericIds,
      modelKey: queryEmbedding.modelKey,
    })
  } catch {
    logger.warn(
      { workspaceId: config.workspaceId },
      "Could not enqueue missing AI file embeddings",
    )
  }
  const searchStartedAt = performance.now()
  const rows = await createAiFileEmbeddingRepository().vectorSearch({
    workspaceId: config.workspaceId,
    fileIds: numericIds,
    queryVector: queryEmbedding.embedding,
    limit: config.maxResults,
    // Files embedded with another model are left out: their vectors are not
    // comparable with this query's.
    modelKey: queryEmbedding.modelKey,
  })
  const parsed = z.array(similaritySearchResultSchema).safeParse(rows)
  if (!parsed.success) {
    logger.warn(
      { workspaceId: config.workspaceId, issues: parsed.error.issues },
      "[ai-package] Invalid similarity search results",
    )
  }
  const results = parsed.success ? parsed.data : []
  if (results.length === 0) {
    await warnOutdatedFiles({
      workspaceId: config.workspaceId,
      fileIds: numericIds,
      modelKey: queryEmbedding.modelKey,
    })
  }
  return {
    matches: results.map((result, index) => ({
      ...result,
      rank: index + 1,
      passedThreshold: result.similarity > similarityThreshold,
    })),
    appliedConfig,
    timingsMs: {
      embed: embedMs,
      search: Math.round(performance.now() - searchStartedAt),
    },
  }
}

export async function performFileSearch(
  args: { query: string },
  config: FileSearchConfig,
): Promise<SimilaritySearchResult[]> {
  const search = await searchKnowledgeChunks(args, config)
  return search.matches
    .filter((result) => result.passedThreshold)
    .map(
      ({ rank: _rank, passedThreshold: _passedThreshold, ...result }) => result,
    )
}

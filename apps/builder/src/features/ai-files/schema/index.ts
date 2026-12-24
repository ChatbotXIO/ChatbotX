import type { AIFileWithEmbeddingStatus } from "@chatbotx.io/business"
import {
  aiEmbeddingStatuses,
  aiFileChunking,
  aiFileChunkingConfig,
  aiFileProcessingRun,
} from "@chatbotx.io/database/partials"
import { aiFileModel, createSelectSchema } from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

const embeddingTargetSchema = z
  .object({
    provider: z.enum(["openai", "gemini"]),
    model: z.string(),
    aiPlatform: z
      .boolean()
      .describe(
        "true when embeddings run on AI Platform: processing and reindexing spend the workspace owner's AI credits.",
      ),
  })
  .nullable()
  .describe(
    "The embedding model the workspace uses now, which processing and aiFiles.reindex use. null = no embedding provider: connect OpenAI or Gemini, or use AI Platform with an OpenAI or Gemini provider.",
  )

export const aiFileResource = createSelectSchema(aiFileModel, {
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
})
  // embeddingModelKey is an internal index fingerprint (which embedding model
  // produced the chunks), not part of the public AI file resource.
  .omit({
    chunking: true,
    chunkingConfig: true,
    embeddingModelKey: true,
    processingRun: true,
  })
  .extend({
    chunking: aiFileChunking
      .nullable()
      .describe(
        "How the file was chunked on its last processing run. null = processed before chunking metadata existed, or not processed yet.",
      ),
    chunkingConfig: aiFileChunkingConfig
      .required()
      .extend({
        isDefault: z
          .boolean()
          .describe(
            "true when no parameters were ever chosen and the defaults apply.",
          ),
      })
      .describe(
        "Effective chunking parameters used on the next processing run: strategy (auto = by file type, prose = force plain text), chunkSize (200-2000 characters), overlapSize (0 to half of chunkSize; ignored for spreadsheets), tabularHeaderRow (1-based spreadsheet row holding the column names). Change them with aiFiles.reindex.",
      ),
    indexOutdated: z
      .boolean()
      .describe(
        "true when some chunks have no position (chunkIndex) yet because they were stored before positions existed; aiFiles.reindex numbers them.",
      ),
    chunkingOutdated: z
      .boolean()
      .describe(
        "true when the file was chunked by an older chunker; call aiFiles.reindex to apply the current one.",
      ),
    embeddingOutdated: z
      .boolean()
      .describe(
        "true when the file was embedded with another embedding model than the one in embeddingTarget (the workspace or its AI Platform changed provider): search and AI agents skip the file until aiFiles.reindex embeds it again. Files embedded before this was tracked are never outdated.",
      ),
    embeddingTarget: embeddingTargetSchema,
    // createSelectSchema types jsonb loosely; override so the spec carries the
    // exact run shape and enums.
    processingRun: aiFileProcessingRun
      .extend({
        stale: z
          .boolean()
          .describe(
            "true when a queued/processing run has had no worker heartbeat for an hour; aiFiles.reindex can replace it.",
          ),
      })
      .nullable()
      .describe(
        "The current or latest processing run (extract, chunk, queue embeddings) of an upload or reindex. null = processed before run tracking existed. status success means chunks are stored and embedding is queued; the file is searchable once processingStatus is also success. status error carries a stable error code.",
      ),
  })

/** The UI reads the public resource shape, which hides embeddingModelKey. */
export type AIFileWithProcessing = Omit<
  AIFileWithEmbeddingStatus,
  "embeddingModelKey"
>

export const listAIFilesRequest = z.object({
  workspaceId: zodBigintAsString(),
})
export type ListAIFilesRequest = z.infer<typeof listAIFilesRequest>

export const listAIFilesResponse = z.object({
  data: z.array(
    aiFileResource.extend({
      url: z.string(),
      chunksCount: z.number(),
      processingStatus: aiEmbeddingStatuses,
    }),
  ),
  embeddingTarget: embeddingTargetSchema,
})
export type ListAIFilesResponse = z.infer<typeof listAIFilesResponse>

export const createAIFileRequest = z.object({
  path: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
})
export type CreateAIFileRequest = z.infer<typeof createAIFileRequest>

/** Shared with `createAIFilePublicRequest` so both paths validate alike. */
export const aiFileUrlField = z.url()
export const aiFileNameField = z.string().trim().min(1)

export const createAIFileFromUrlRequest = z.object({
  name: aiFileNameField,
  url: aiFileUrlField,
})
export type CreateAIFileFromUrlRequest = z.infer<
  typeof createAIFileFromUrlRequest
>

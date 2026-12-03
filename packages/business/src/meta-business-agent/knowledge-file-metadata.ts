import { z } from "zod"

/**
 * What only Meta's knowledge files keep in the `TemporaryFile.metadata` column:
 * versioned, parsed here and nowhere else. Shared fields get a column.
 */
export const knowledgeFileMetadataSchema = z.object({
  version: z.literal(1).default(1),
  // The owner cleared a failed upload from the list.
  dismissedAt: z.iso.datetime().optional(),
})
export type KnowledgeFileMetadata = z.infer<typeof knowledgeFileMetadataSchema>

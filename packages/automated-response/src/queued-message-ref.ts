import type { MessageRef } from "@chatbotx.io/database/repositories"
import { isNumericId } from "@chatbotx.io/utils"
import { z } from "zod"
import { logger } from "./lib/logger"

export type QueuedMessageEntries = {
  /** The id of every valid entry in Redis list order (duplicates included). */
  orderedIds: string[]
  /** Entries stored as a bare message id, written before refs existed. */
  legacyIds: string[]
  /** Entries stored as `{ id, createdAt }`. */
  refs: MessageRef[]
}

// SQL casts the whole id list to `bigint[]`, so one non-numeric id would fail
// the query for every message in the queue.
const messageIdSchema = z.string().refine(isNumericId, "not a numeric id")

const queuedMessageRefSchema = z.object({
  id: messageIdSchema,
  createdAt: z.string().pipe(z.coerce.date()),
})

const queuedEntrySchema = z.union([messageIdSchema, queuedMessageRefSchema])

/** The message id of one queue entry; undefined for an invalid entry. */
export const queuedEntryMessageId = (value: unknown): string | undefined => {
  const parsed = queuedEntrySchema.safeParse(value)
  if (!parsed.success) {
    return
  }
  return typeof parsed.data === "string" ? parsed.data : parsed.data.id
}

/**
 * Splits the debounce list (`simpleQueue.getAll`) into its two entry formats.
 * An entry that is neither is skipped and logged without its content (it is
 * untrusted), so one bad entry cannot block the rest.
 */
export const parseQueuedMessageEntries = (
  values: readonly unknown[],
): QueuedMessageEntries => {
  const entries: QueuedMessageEntries = {
    orderedIds: [],
    legacyIds: [],
    refs: [],
  }

  values.forEach((value, position) => {
    const parsed = queuedEntrySchema.safeParse(value)
    if (!parsed.success) {
      logger.warn(
        {
          position,
          entryType: value === null ? "null" : typeof value,
          issues: parsed.error.issues.map((issue) => ({
            code: issue.code,
            path: issue.path,
          })),
        },
        "Skipped invalid queue entry",
      )
    } else if (typeof parsed.data === "string") {
      entries.orderedIds.push(parsed.data)
      entries.legacyIds.push(parsed.data)
    } else {
      entries.orderedIds.push(parsed.data.id)
      entries.refs.push(parsed.data)
    }
  })

  return entries
}

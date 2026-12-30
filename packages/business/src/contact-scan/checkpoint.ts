import {
  type ContactScanCheckpoint,
  type ContactScanCheckpointItem,
  contactScanCheckpointSchema,
  finishedContactScanCheckpointItem,
} from "@chatbotx.io/database/partials"
import { ChatbotXException } from "../errors"

/** The checkpoint a scan run stored; a missing or malformed one is an error, never a guess. */
export const readContactScanCheckpoint = (
  stored: unknown,
): ContactScanCheckpoint => {
  const parsed = contactScanCheckpointSchema.safeParse(stored)
  if (!parsed.success) {
    throw new ChatbotXException(
      "The contact scan checkpoint is missing or malformed.",
      "contactScanCheckpointInvalid",
      500,
    )
  }
  return parsed.data
}

/** The item of the current batch for one conversation, or `null` when the batch does not hold it. */
export const findCheckpointItem = (
  checkpoint: ContactScanCheckpoint,
  conversationId: string,
): ContactScanCheckpointItem | null =>
  checkpoint.batch?.items.find(
    (item) => item.conversationId === conversationId,
  ) ?? null

/**
 * The checkpoint with these conversations marked done, and how many of them
 * were not done before: only those count toward the run's progress, so a
 * replayed write never counts an item twice. A finished item keeps only what
 * identifies it (`finishedContactScanCheckpointItem`). A conversation the batch does not
 * hold is left out of the count.
 */
export const markCheckpointItemsDone = (
  checkpoint: ContactScanCheckpoint,
  conversationIds: readonly string[],
): { checkpoint: ContactScanCheckpoint; newlyDone: number } => {
  const batch = checkpoint.batch
  if (!batch) {
    return { checkpoint, newlyDone: 0 }
  }
  const wanted = new Set(conversationIds)
  let newlyDone = 0
  const items = batch.items.map((item) => {
    if (!wanted.has(item.conversationId) || item.done) {
      return item
    }
    newlyDone += 1
    return finishedContactScanCheckpointItem(item)
  })
  return {
    checkpoint: { ...checkpoint, batch: { ...batch, items } },
    newlyDone,
  }
}

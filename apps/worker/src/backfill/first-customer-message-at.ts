import { conversationService } from "@chatbotx.io/business"
import {
  enqueueFirstCustomerMessageBackfill,
  type LowJobBackfillFirstCustomerMessageAt,
} from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"

/** Conversations read per batch: one earliest-message statement per workspace present in it. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE = 200

/** Pause before the next batch: the run reads message history and must stay a trickle. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS = 2000

/**
 * One batch of the `firstCustomerMessageAt` backfill, then the next job. Every
 * step is idempotent (`LEAST`, a cursor passing the same conversations), so a
 * retried or duplicated batch only repeats work. The blocked-owner guard runs
 * per workspace inside the service (AGENTS.md invariant 15: a blocked owner is
 * a bare skip, never a throw), so a frozen workspace is logged here and the run
 * goes on; its conversations are not revisited, so the run must be repeated
 * once the workspace is active. A short batch ends the run.
 */
export async function backfillFirstCustomerMessageAt(
  data: LowJobBackfillFirstCustomerMessageAt["data"],
): Promise<void> {
  const { cursor } = data
  const startedAt = Date.now()
  const batch = await conversationService.backfillFirstCustomerMessageBatch({
    afterConversationId: cursor.afterConversationId,
    cutoff: new Date(cursor.cutoff),
    limit: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
  })
  // Progress of the run: where this batch started and ended, what it read and
  // wrote, how long it took. One line per batch, so a long run can be followed.
  logger.info(
    {
      cutoff: cursor.cutoff,
      afterConversationId: cursor.afterConversationId,
      lastConversationId: batch.lastConversationId,
      scannedCount: batch.conversationCount,
      changedCount: batch.changedCount,
      elapsedMs: Date.now() - startedAt,
    },
    "firstCustomerMessageAt backfill batch",
  )
  if (batch.skippedWorkspaceIds.length > 0) {
    logger.warn(
      { cursor, skippedWorkspaceIds: batch.skippedWorkspaceIds },
      "firstCustomerMessageAt backfill skipped frozen workspaces; once they are active start a new run with a later --cutoff",
    )
  }
  if (
    !batch.lastConversationId ||
    batch.conversationCount < FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE
  ) {
    logger.info({ cursor }, "firstCustomerMessageAt backfill finished")
    return
  }
  await enqueueFirstCustomerMessageBackfill(
    {
      cutoff: cursor.cutoff,
      afterConversationId: batch.lastConversationId,
    },
    FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
  )
}

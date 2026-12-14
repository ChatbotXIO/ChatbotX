import { conversationService } from "@chatbotx.io/business"
import type { StatementTimeout } from "@chatbotx.io/database/client"
import {
  enqueueFirstCustomerMessageBackfill,
  type LowJobBackfillFirstCustomerMessageAt,
} from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"

/** Candidates (every conversation created before the run start) handled per step: read by one earliest-message statement per message database and age bucket, whatever the number of workspaces in it. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE = 1000

/** Primary-key rows one statement may scan: bounds the cost of a stretch of the table with few or no candidates. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_SCAN_WINDOW_ROWS = 20_000

/** Scan windows one step may take: with the window, at most 200 000 primary-key rows per job. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_MAX_WINDOWS = 10

/** Timeout of every statement of the step's database reads and writes: a cancelled statement fails the job, which BullMQ retries. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_STATEMENT_TIMEOUT =
  "60s" satisfies StatementTimeout

/** Pause before the next step: the run reads message history and must stay a trickle. */
export const FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS = 500

/**
 * One step of the `firstCustomerMessageAt` backfill, then the next job. Every
 * write is idempotent and only moves a marker earlier, and the cursor only moves
 * forward, so a retried or duplicated step only repeats work. The run ends when
 * a step reaches the end of the primary-key range. A statement that times out
 * throws, so the job fails and BullMQ retries it (never a silent skip). Why it
 * runs for every workspace, frozen ones included, and a deliberate exception to
 * AGENTS.md invariant 15: see the job JSDoc in
 * `packages/worker-config/src/queues/low/index.ts`.
 */
export async function backfillFirstCustomerMessageAt(
  data: LowJobBackfillFirstCustomerMessageAt["data"],
): Promise<void> {
  const { cursor } = data
  const stepStartedAt = Date.now()
  const batch = await conversationService.backfillFirstCustomerMessageBatch({
    afterConversationId: cursor.afterConversationId,
    runStart: new Date(cursor.runStart),
    limit: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
    scanWindowRows: FIRST_CUSTOMER_MESSAGE_BACKFILL_SCAN_WINDOW_ROWS,
    maxWindows: FIRST_CUSTOMER_MESSAGE_BACKFILL_MAX_WINDOWS,
    statementTimeout: FIRST_CUSTOMER_MESSAGE_BACKFILL_STATEMENT_TIMEOUT,
  })
  // One line per step, so a long run can be followed: where it started and
  // ended (primary-key position), what it selected as candidates and wrote, how
  // long it took.
  logger.info(
    {
      runStart: cursor.runStart,
      afterConversationId: cursor.afterConversationId,
      lastConversationId: batch.lastConversationId,
      scanWindows: batch.windowCount,
      candidateCount: batch.candidateCount,
      workspaceCount: batch.workspaceCount,
      changedCount: batch.changedCount,
      elapsedMs: Date.now() - stepStartedAt,
    },
    "firstCustomerMessageAt backfill step",
  )
  if (batch.done) {
    logger.info(
      {
        runStart: cursor.runStart,
        durationMs: Date.now() - new Date(cursor.runStart).getTime(),
      },
      "firstCustomerMessageAt backfill finished",
    )
    return
  }
  await enqueueFirstCustomerMessageBackfill(
    {
      runStart: cursor.runStart,
      afterConversationId: batch.lastConversationId,
    },
    FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
  )
}

import { EXPIRE_BATCH, socialPostApprovalService } from "@chatbotx.io/business"
import { logger } from "../../lib/logger"

/** Batches one tick may run: a backlog (the worker was down) drains over a few ticks, never one long statement. */
const MAX_BATCHES_PER_TICK = 20

/**
 * Every minute: AI series posts whose slot passed without a decision become
 * `expired` and stay drafts. Each batch is one short transaction that locks
 * its rows with `SKIP LOCKED`, so two ticks (or a member approving at that
 * moment) never block or double-process a post; no distributed lock is needed.
 * Not workspace-guarded: an expired post is only taken out of the pending list.
 */
export async function expireAiSeriesApprovals(): Promise<number> {
  let total = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch += 1) {
    const moved = await socialPostApprovalService.expireOverdue(EXPIRE_BATCH)
    total += moved
    if (moved < EXPIRE_BATCH) {
      break
    }
  }
  if (total > 0) {
    logger.info({ expired: total }, "ai series: posts expired without approval")
  }
  return total
}

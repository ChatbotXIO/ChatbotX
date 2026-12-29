import {
  adsAttentionRepository,
  adsAttentionWebhookRepository,
} from "@chatbotx.io/database/repositories"
import { logger } from "../logger"

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
/** Resolved items are kept 30 days after they resolved (plan §5 PR 2). */
export const RESOLVED_ITEM_RETENTION_MS = 30 * DAY_MS
/** Dispatched outbox rows are kept a week (longer than the 3-day delivery history); an undispatched row is never deleted. */
export const DISPATCHED_EVENT_RETENTION_MS = 7 * DAY_MS
/** Webhook storm summaries and their members are kept 30 days after they were sealed (listable meanwhile); an unsealed one is never deleted. */
export const WEBHOOK_SUMMARY_RETENTION_MS = 30 * DAY_MS
const CLEANUP_BATCH = 500
/** Each step has its own budget, so a long backlog in one never starves the other. */
export const STEP_BUDGET_MS = {
  resolvedItems: MINUTE_MS,
  dispatchedEvents: MINUTE_MS,
  webhookSummaries: MINUTE_MS,
} as const

/** Runs `step` in batches until it does less than a full batch or its budget is spent; returns the rows it handled. */
async function drainBatches(
  step: () => Promise<number>,
  budgetMs: number,
): Promise<number> {
  const deadline = Date.now() + budgetMs
  let handled = 0
  while (Date.now() < deadline) {
    const count = await step()
    handled += count
    if (count < CLEANUP_BATCH) {
      break
    }
  }
  return handled
}

/** Deletes expired summaries one at a time (members in batches, then the summary) until none is left or the budget is spent. */
async function deleteExpiredSummaries(now: Date): Promise<number> {
  const deadline = Date.now() + STEP_BUDGET_MS.webhookSummaries
  const cutoff = new Date(now.getTime() - WEBHOOK_SUMMARY_RETENTION_MS)
  let deleted = 0
  while (Date.now() < deadline) {
    const count = await adsAttentionWebhookRepository.deleteSummaryBatchBefore({
      cutoff,
      memberLimit: CLEANUP_BATCH,
    })
    if (count === 0) {
      break
    }
    deleted += count
  }
  return deleted
}

/**
 * Hourly, next to the sync maintenance: deletes resolved items past 30 days
 * dispatched events past 7 days and webhook summaries (members first) past 30
 * days, each step bounded by its own budget.
 * The items of a deleted account are drained by the account's deletion,
 * under its gate (`advertisingSyncRepository.deleteAccountSlice`).
 */
export async function maintainAdsAttention(
  now: Date = new Date(),
): Promise<void> {
  const deletedItems = await drainBatches(
    () =>
      adsAttentionRepository.deleteResolvedBefore(
        new Date(now.getTime() - RESOLVED_ITEM_RETENTION_MS),
        CLEANUP_BATCH,
      ),
    STEP_BUDGET_MS.resolvedItems,
  )
  const deletedEvents = await drainBatches(
    () =>
      adsAttentionRepository.deleteDispatchedEventsBefore(
        new Date(now.getTime() - DISPATCHED_EVENT_RETENTION_MS),
        CLEANUP_BATCH,
      ),
    STEP_BUDGET_MS.dispatchedEvents,
  )
  const deletedSummaryRows = await deleteExpiredSummaries(now)
  logger.info(
    { deletedItems, deletedEvents, deletedSummaryRows },
    "Ads attention maintenance finished",
  )
}

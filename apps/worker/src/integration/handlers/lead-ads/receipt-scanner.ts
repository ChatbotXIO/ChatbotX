import { isAdsLeadsDisabled } from "@chatbotx.io/business/ads-lead/env"
import { adsLeadReceiptService } from "@chatbotx.io/business/ads-lead/receipt-processing"
import { isBlockedWorkspace } from "../../../lib/is-blocked-workspace"
import { processReceipt } from "./receipt-processor"

/** One run stays under the 50 second lock of its schedule. */
const SCAN_BUDGET_MILLISECONDS = 40_000
const SCAN_BATCH_SIZE = 20
const SCAN_CONCURRENCY = 5

/** One due receipt: deferred when its owner is blocked, otherwise processed under a lease. */
export const processDueReceipt = async (row: {
  id: string
  workspaceId: string
}): Promise<void> => {
  if (isAdsLeadsDisabled()) {
    return
  }
  if (await isBlockedWorkspace(row.workspaceId)) {
    await adsLeadReceiptService.deferBlocked(row.id)
    return
  }
  await processReceipt(row.id)
}

/**
 * The receipt scanner (every minute): takes the receipts that are due, a few at a time, and
 * processes them. It works in either rollout mode, so receipts that exist keep draining after
 * a hold, and does nothing while the lead engine is switched off.
 */
export const runAdsLeadReceiptScan = async (
  now: () => number = Date.now,
): Promise<{ processed: number }> => {
  if (isAdsLeadsDisabled()) {
    return { processed: 0 }
  }
  const deadline = now() + SCAN_BUDGET_MILLISECONDS
  let processed = 0
  // A receipt that stays due after its turn (taken by another process) is not retried within the run.
  const seen = new Set<string>()
  while (now() < deadline) {
    const due = (await adsLeadReceiptService.listDue(SCAN_BATCH_SIZE)).filter(
      (row) => !seen.has(row.id),
    )
    if (due.length === 0) {
      break
    }
    for (const row of due) {
      seen.add(row.id)
    }
    for (
      let from = 0;
      from < due.length && now() < deadline;
      from += SCAN_CONCURRENCY
    ) {
      await Promise.all(
        due.slice(from, from + SCAN_CONCURRENCY).map(processDueReceipt),
      )
      processed += Math.min(SCAN_CONCURRENCY, due.length - from)
    }
  }
  return { processed }
}

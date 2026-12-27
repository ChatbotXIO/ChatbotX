import { ADS_CHANGE_RETENTION_MONTHS } from "@chatbotx.io/database/partials"
import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { adsCreateRepository } from "@chatbotx.io/database/repositories/ads-create"

/** Requests deleted per batch (their changes, at most 50 each, go with them). */
export const RETENTION_BATCH_SIZE = 100
/** One run deletes for at most this long (its lock lives 20 minutes); the next run continues. */
export const RETENTION_RUN_BUDGET_MS = 10 * 60_000

/**
 * Deletes the write history older than the retention (25 months), in bounded
 * batches. A key older than that is no longer remembered: a replay of it is a
 * new request (documented).
 */
export async function purgeExpiredAdsChanges(
  now: Date = new Date(),
): Promise<{ deleted: number }> {
  let deleted = 0
  const deadline = Date.now() + RETENTION_RUN_BUDGET_MS
  while (Date.now() < deadline) {
    const retention = {
      now,
      months: ADS_CHANGE_RETENTION_MONTHS,
      limit: RETENTION_BATCH_SIZE,
    }
    // The create ledger (steps and commitments cascade) is kept as long as the write history.
    const count =
      (await adsChangeRepository.deleteExpired(retention)) +
      (await adsCreateRepository.deleteExpired(retention))
    deleted += count
    if (count < RETENTION_BATCH_SIZE) {
      break
    }
  }
  return { deleted }
}

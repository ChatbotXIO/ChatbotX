import { db } from "@chatbotx.io/database/client"
import { adsLeadRetentionRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { logger } from "../logger"
import { assertLeadCapability, ensureLeadFeaturesFloor } from "./capability"

/** Lead answers are kept this long after the lead's own time, then redacted. */
export const ADS_LEAD_RETENTION_MONTHS = 25
const BATCH_SIZE = 500
/** Ids are sparse, so a start point drawn over the key space reaches every row over runs. */
const KEY_SPACE = 2 ** 62

/**
 * Mandatory maintenance (runs in every mode, even with the engine switched off): redacts the
 * answers and consent answers of leads past the retention period. Not an erasure: ids, status,
 * value and the identity stay. The walk starts at a random point and wraps once.
 */
export const runAdsLeadRetention = async (budget: {
  maxMilliseconds: number
  now?: () => number
  batchSize?: number
  months?: number
}): Promise<{ scanned: number; redacted: number }> => {
  const now = budget.now ?? Date.now
  const batchSize = budget.batchSize ?? BATCH_SIZE
  await db.transaction((tx) => assertLeadCapability(tx, "maintenance"))
  // The floors rise before the first redaction can be written.
  await ensureLeadFeaturesFloor()
  const deadline = now() + budget.maxMilliseconds
  const pivot = BigInt(Math.floor(Math.random() * KEY_SPACE)).toString()
  let scanned = 0
  let redacted = 0
  for (const start of [pivot, null]) {
    let cursor = start
    while (now() < deadline) {
      const batch = await adsLeadRetentionRepository.redactBatch({
        cursor,
        batchSize,
        months: budget.months ?? ADS_LEAD_RETENTION_MONTHS,
      })
      scanned += batch.scanned
      redacted += batch.redacted
      if (batch.scanned < batchSize || !batch.lastId) {
        break
      }
      cursor = batch.lastId
    }
  }
  if (redacted > 0) {
    logger.info({ scanned, redacted }, "Ads lead retention run")
  }
  return { scanned, redacted }
}

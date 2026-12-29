import { adsLeadMaintenanceRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { logger } from "../logger"

const IDENTITY_BATCH_SIZE = 500
const RECONCILE_BATCH_SIZE = 500
/** Ids are sparse, so a start point drawn between the smallest and largest key reaches every row over runs. */
const KEY_SPACE = 2 ** 62

type Budget = {
  maxMilliseconds: number
  now?: () => number
  /** Rows per batch; a test shrinks it to cross batch boundaries. */
  batchSize?: number
}

/**
 * Gives every lead row linked to a contact its identity row (an identity written before the
 * identity table existed has none), walking by lead id. Idempotent and killable; the rows a
 * run recorded stay recorded, and the next run walks past them. When a whole pass from the
 * start to the end records nothing, the backfill is finished and later runs are one read.
 */
export const runAdsLeadIdentityBackfill = async (
  budget: Budget,
): Promise<{ done: boolean; inserted: number }> => {
  const now = budget.now ?? Date.now
  if (await adsLeadMaintenanceRepository.isIdentityBackfillDone()) {
    return { done: true, inserted: 0 }
  }
  const deadline = now() + budget.maxMilliseconds
  let cursor: string | null = null
  let inserted = 0
  while (now() < deadline) {
    const batch = await adsLeadMaintenanceRepository.backfillIdentitiesBatch({
      cursor,
      batchSize: IDENTITY_BATCH_SIZE,
    })
    inserted += batch.inserted
    if (batch.scanned < IDENTITY_BATCH_SIZE) {
      // The walk reached the end of the table: a clean pass means nothing was missing.
      if (inserted === 0) {
        await adsLeadMaintenanceRepository.markIdentityBackfillDone()
        return { done: true, inserted }
      }
      break
    }
    cursor = batch.lastId
  }
  logger.info({ inserted }, "Ads lead identity backfill run")
  return { done: false, inserted }
}

/**
 * Erases the lead side of contacts that were deleted without the deletion hook: for each
 * identity whose contact is gone it writes the tombstone, scrubs the lead rows and drops
 * the identity. The walk starts at a random point of the key space and wraps once, so a run
 * that ends on its budget still reaches the tail over time. Never deletes a contact.
 */
export const runAdsLeadErasureReconcile = async (
  budget: Budget,
): Promise<{ scanned: number; erasedContacts: number }> => {
  const now = budget.now ?? Date.now
  const batchSize = budget.batchSize ?? RECONCILE_BATCH_SIZE
  const deadline = now() + budget.maxMilliseconds
  const pivot = BigInt(Math.floor(Math.random() * KEY_SPACE))
  const starts = [
    {
      workspaceId: pivot.toString(),
      network: "",
      leadgenId: "",
      contactId: "0",
    },
    null,
  ]
  let scanned = 0
  let erasedContacts = 0
  for (const start of starts) {
    let cursor = start
    while (now() < deadline) {
      const batch = await adsLeadMaintenanceRepository.reconcileErasuresBatch({
        cursor,
        batchSize,
      })
      scanned += batch.scanned
      erasedContacts += batch.erasedContacts
      if (batch.scanned < batchSize) {
        break
      }
      cursor = batch.last
    }
  }
  if (erasedContacts > 0) {
    logger.info({ scanned, erasedContacts }, "Ads lead erasure reconcile run")
  }
  return { scanned, erasedContacts }
}

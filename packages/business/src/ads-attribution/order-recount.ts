import { db, sql } from "@chatbotx.io/database/client"
import {
  contactInboxRepository,
  contactReferralEventRepository,
  contactRepository,
  orderRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { advertisingAttributionFactRepository } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import type {
  AdsAttributionContactOrdersCursor,
  AdsAttributionContactOrdersJobData,
  AdsAttributionOrderJobData,
} from "@chatbotx.io/worker-config"
import { factRetentionCutoff, ORDERS_COUNTED_GRACE_MS } from "./constants"
import { findOrRecordOrdersCountedSince } from "./counted-since"
import { buildOrderFactPayload } from "./fact-payload"
import { isAdsAttributionEnabled } from "./keys"
import { retractStoredFact } from "./retract"

/**
 * Orders before counting started, or past retention, are never recorded. The
 * grace keeps the order whose change queued the first job, stored a moment
 * before that job recorded the marker.
 */
const isCountableOrderTime = (createdAt: Date, countedSince: Date): boolean =>
  createdAt.getTime() >= countedSince.getTime() - ORDERS_COUNTED_GRACE_MS &&
  createdAt >= factRetentionCutoff()

/** Orders one contact-orders job recounts; the rest goes to a continuation job. */
export const CONTACT_ORDERS_PAGE_SIZE = 50

/**
 * Re-derives the fact of one order from its current state: credited to the
 * contact's winning ad touch on any inbox, to no ad, or no longer counted when
 * the order is gone or has no contact. Runs in one transaction holding the
 * workspace fence, the live contact and a per-order lock, so two jobs of one
 * order never decide at the same time. A contact that changed under the job
 * throws, so the job retries on the new one.
 */
export const recountOrder = async (
  job: AdsAttributionOrderJobData["data"],
  ordersCountedSince?: Date,
): Promise<void> => {
  if (!isAdsAttributionEnabled()) {
    return
  }
  // The first recount of the deployment records when counting started.
  const countedSince =
    ordersCountedSince ?? (await findOrRecordOrdersCountedSince())
  const { workspaceId, orderId } = job
  // Checked before any lock: a store's history sync queues every old order,
  // and those can never be recorded. A gone order still retracts below.
  const created = await orderRepository.findCreatedAt({ workspaceId, orderId })
  if (created && !isCountableOrderTime(created.createdAt, countedSince)) {
    return
  }
  await db.transaction(async (tx) => {
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        tx,
      ))
    ) {
      return
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`ads-attribution-order:${workspaceId}:${orderId}`}, 0))`,
    )
    const [stored] = await advertisingAttributionFactRepository.findMany(
      { workspaceId, outcomeType: "orderCreated", outcomeKeys: [orderId] },
      tx,
    )
    const unlocked = await orderRepository.find({ workspaceId, orderId }, tx)
    if (!unlocked?.contactId) {
      // Retract only while the fact's contact is live: a contact deletion
      // that committed in between must not get a retracted row back.
      if (
        stored &&
        (
          await contactRepository.lockLiveIds(
            { workspaceId, ids: [stored.contactId] },
            tx,
          )
        ).has(stored.contactId)
      ) {
        await retractStoredFact(tx, stored)
      }
      return
    }
    if (!created) {
      // Read as gone before the transaction: retry on the current state.
      throw new Error("The order appeared while it was recounted")
    }
    const { contactId } = unlocked
    const live = await contactRepository.lockLiveIds(
      { workspaceId, ids: [contactId] },
      tx,
    )
    if (!live.has(contactId)) {
      return
    }
    const order = await orderRepository.find({ workspaceId, orderId }, tx)
    if (order?.contactId !== contactId) {
      throw new Error("The order changed contact while it was recounted")
    }
    const touch =
      await contactReferralEventRepository.findWinningAdTouchForContact(
        { workspaceId, contactId, at: created.createdAtText },
        tx,
      )
    const touchContactInbox = touch
      ? await contactInboxRepository.findModelByIdForWorkspace(
          { id: touch.contactInboxId, workspaceId },
          tx,
        )
      : null
    await advertisingAttributionFactRepository.upsert(
      buildOrderFactPayload({
        order,
        contactId,
        touch,
        touchInboxId: touchContactInbox?.inboxId ?? null,
      }),
      stored ?? null,
      tx,
    )
  })
}

/**
 * Re-derives the facts of a contact's orders created in a range, one page of
 * orders at a time. Resolves the cursor of the next page, or null when done.
 */
export const recountContactOrders = async (
  job: AdsAttributionContactOrdersJobData["data"],
): Promise<AdsAttributionContactOrdersCursor | null> => {
  if (!isAdsAttributionEnabled()) {
    return null
  }
  const countedSince = await findOrRecordOrdersCountedSince()
  const orderIds = await orderRepository.listIdsByContactCreatedBetween({
    workspaceId: job.workspaceId,
    contactId: job.contactId,
    from: new Date(job.from),
    to: new Date(job.to),
    afterId: job.cursor?.orderId,
    limit: CONTACT_ORDERS_PAGE_SIZE,
  })
  for (const orderId of orderIds) {
    await recountOrder({ workspaceId: job.workspaceId, orderId }, countedSince)
  }
  const last = orderIds.at(-1)
  return last && orderIds.length === CONTACT_ORDERS_PAGE_SIZE
    ? { orderId: last }
    : null
}

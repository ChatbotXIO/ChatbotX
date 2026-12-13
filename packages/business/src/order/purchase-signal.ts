import type { OrderModel } from "@chatbotx.io/database/types"
import { contactInboxService } from "../contact-inbox/service"
import { ecommerceSettingsService } from "../ecommerce-settings/service"
import { ChatbotXException } from "../errors"
import {
  type OrderGoogleAdsSignal,
  sendOrderGoogleAdsConversion,
} from "../google-ads/order-purchase"
import { logger } from "../logger"
import { sendManualEvent } from "../meta-conversions/manual-event"
import {
  type OrderTiktokSignal,
  sendOrderTiktokPurchase,
} from "../tiktok-events/order-purchase"
import { workspaceService } from "../workspace/service"

/** A manually settled order counts as a sale once it is confirmed and paid. */
const SOLD_STATUSES: ReadonlySet<OrderModel["status"]> = new Set([
  "accepted",
  "shipped",
  "concluded",
])

/** Whether a member's order is a confirmed, paid sale Meta should hear about. */
export const isOrderPurchaseDue = (
  order: Pick<
    OrderModel,
    "source" | "status" | "paymentStatus" | "contactInboxId"
  >,
): boolean =>
  order.source === "manual" &&
  order.paymentStatus === "paid" &&
  SOLD_STATUSES.has(order.status) &&
  Boolean(order.contactInboxId)

/** The key that makes one order one Purchase, however often it is asked for. */
export const orderPurchaseIdempotencyKey = (orderId: string) =>
  `order-purchase:${orderId}`

/** What became of an order's Purchase: the Meta event it made, or why none was made. */
export type OrderPurchaseSignal =
  | { status: "submitted"; eventId: string; capiStatus: string }
  | { status: "skipped"; reason: string }

/**
 * Sends a `Purchase` for a member's order to the Meta dataset of the
 * conversation's channel (Conversions API for Business Messaging), with the
 * order's value, currency and lines. Sent for every customer, not only those
 * who came from an ad, once the order is confirmed and paid.
 *
 * Best effort and once per order: the idempotency key replays the first send,
 * and the one-event-per-order ledger (`orderEventDedup`) keeps an Auto send rule
 * and this send from both reaching Meta. A channel without a dataset, a lost
 * connection or any other refusal is logged and answered `skipped`, never thrown:
 * the order itself already changed. Skipped as `disabled` when the store turned
 * Meta off in its ad signals (`ecommerceSettings.updateAdSignals`).
 */
export const sendOrderPurchaseSignal = async (
  order: OrderModel,
): Promise<OrderPurchaseSignal> => {
  if (!(isOrderPurchaseDue(order) && order.contactInboxId)) {
    return { status: "skipped", reason: "notDue" }
  }
  try {
    const adSignals = await ecommerceSettingsService.getAdSignals(
      order.workspaceId,
    )
    if (!adSignals.meta) {
      return { status: "skipped", reason: "disabled" }
    }
    const [workspace, contactInbox] = await Promise.all([
      workspaceService.findById({ id: order.workspaceId }),
      contactInboxService.findByIdForWorkspace({
        id: order.contactInboxId,
        workspaceId: order.workspaceId,
      }),
    ])
    if (!contactInbox) {
      return { status: "skipped", reason: "contactInboxGone" }
    }
    const result = await sendManualEvent({
      workspace,
      contactInbox,
      event: "purchase",
      orderNumber: order.number,
      idempotencyKey: orderPurchaseIdempotencyKey(order.id),
      conversationId: order.conversationId ?? undefined,
    })
    return {
      status: "submitted",
      eventId: result.id,
      capiStatus: result.status,
    }
  } catch (err) {
    if (err instanceof ChatbotXException) {
      logger.info(
        { orderId: order.id, code: err.code },
        "[order] purchase not sent to Meta",
      )
      return { status: "skipped", reason: err.code }
    }
    logger.warn(
      { err, orderId: order.id },
      "[order] could not send the purchase to Meta",
    )
    return { status: "skipped", reason: "error" }
  }
}

/** What became of a sale on every ad platform that hears of it. */
export type OrderSignals = {
  purchase: OrderPurchaseSignal
  googleAds: OrderGoogleAdsSignal
  tiktok: OrderTiktokSignal
}

/**
 * Tells every ad platform about a confirmed, paid order once: the Meta
 * Purchase, the Google Ads conversion and the TikTok Purchase. Each platform is independent and best
 * effort: one failing never stops the other, and nothing is thrown.
 */
export const sendOrderSignals = async (
  order: OrderModel,
): Promise<OrderSignals> => {
  if (!isOrderPurchaseDue(order)) {
    const notDue = { status: "skipped", reason: "notDue" } as const
    return { purchase: notDue, googleAds: notDue, tiktok: notDue }
  }
  const [purchase, googleAds, tiktok] = await Promise.all([
    sendOrderPurchaseSignal(order),
    sendOrderGoogleAdsConversion(order),
    sendOrderTiktokPurchase(order),
  ])
  return { purchase, googleAds, tiktok }
}

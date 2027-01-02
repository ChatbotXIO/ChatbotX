import type { OrderModel } from "@chatbotx.io/database/types"
import {
  type OrderGoogleAdsSignal,
  sendOrderGoogleAdsConversion,
} from "../google-ads/order-purchase"
import { logger } from "../logger"
import {
  type OrderTiktokSignal,
  sendOrderTiktokPurchase,
} from "../tiktok-events/order-purchase"

/** A manually settled order counts as a sale once it is confirmed and paid. */
const SOLD_STATUSES: ReadonlySet<OrderModel["status"]> = new Set([
  "accepted",
  "shipped",
  "concluded",
])

/** Whether a member's order is a confirmed, paid sale the ad platforms should hear about. */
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

/** What became of a sale on every ad platform that hears of it. */
export type OrderSignals = {
  /** Meta is never sent to from here: Auto send rules are (`sentByRule`) for a due sale. */
  purchase: { status: "skipped"; reason: "sentByRule" | "notDue" }
  googleAds: OrderGoogleAdsSignal
  tiktok: OrderTiktokSignal
}

/**
 * Tells the ad platforms that take an order's sale directly about a confirmed,
 * paid order once: the Google Ads conversion and the TikTok Purchase. Each is
 * independent and best effort: one failing never stops the other, and nothing is
 * thrown. Meta is not sent from here: Auto send rules record its events with the
 * order write, so `purchase` only says whether this is a sale they can send.
 */
export const sendOrderSignals = async (
  order: OrderModel,
): Promise<OrderSignals> => {
  if (!isOrderPurchaseDue(order)) {
    logger.info(
      {
        orderId: order.id,
        workspaceId: order.workspaceId,
        source: order.source,
        status: order.status,
        paymentStatus: order.paymentStatus,
        hasContactInbox: Boolean(order.contactInboxId),
      },
      order.status === "cancelled"
        ? "[order] cancelled; no ad signal sent (a Purchase sent before is not taken back)"
        : "[order] not a confirmed, paid sale yet; no ad signal sent",
    )
    const notDue = { status: "skipped", reason: "notDue" } as const
    return { purchase: notDue, googleAds: notDue, tiktok: notDue }
  }
  const [googleAds, tiktok] = await Promise.all([
    sendOrderGoogleAdsConversion(order),
    sendOrderTiktokPurchase(order),
  ])
  return {
    purchase: { status: "skipped", reason: "sentByRule" },
    googleAds,
    tiktok,
  }
}

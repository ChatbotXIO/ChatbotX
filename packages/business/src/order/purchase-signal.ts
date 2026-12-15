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

/** The order events a member's order reports to Meta: the sale and its lifecycle. */
type OrderMetaEvent =
  | "purchase"
  | "orderCreated"
  | "orderShipped"
  | "orderDelivered"
  | "orderCanceled"

/**
 * Sends one event of a member's order to the Meta dataset of the conversation's
 * channel (Conversions API for Business Messaging), with the order's value,
 * currency and lines, and its number as `order_id` so Meta links every event of
 * the order. Sent for every customer, not only those who came from an ad.
 *
 * Best effort and once per order and event: the idempotency key replays the
 * first send, and the one-event-per-order ledger (`orderEventDedup`) keeps an
 * Auto send rule and this send from both reaching Meta. A channel without a
 * dataset, a lost connection or any other refusal is logged and answered
 * `skipped`, never thrown: the order itself already changed. Skipped as
 * `disabled` when the store turned Meta off in its ad signals
 * (`ecommerceSettings.updateAdSignals`).
 */
const sendOrderMetaEvent = async (
  order: OrderModel,
  event: OrderMetaEvent,
  idempotencyKey: string,
): Promise<OrderPurchaseSignal> => {
  const logged = { orderId: order.id, workspaceId: order.workspaceId, event }
  if (!order.contactInboxId) {
    return { status: "skipped", reason: "notDue" }
  }
  try {
    const adSignals = await ecommerceSettingsService.getAdSignals(
      order.workspaceId,
    )
    if (!adSignals.meta) {
      logger.info(
        logged,
        "[order] event not sent to Meta: turned off in ad signals",
      )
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
      event,
      orderNumber: order.number,
      idempotencyKey,
      conversationId: order.conversationId ?? undefined,
    })
    logger.info(
      {
        ...logged,
        metaCapiEventId: result.id,
        capiStatus: result.status,
        alreadySent: result.duplicate,
      },
      result.duplicate
        ? "[order] event already sent to Meta for this order; not sent again"
        : "[order] event submitted to Meta",
    )
    return {
      status: "submitted",
      eventId: result.id,
      capiStatus: result.status,
    }
  } catch (err) {
    if (err instanceof ChatbotXException) {
      logger.info(
        { ...logged, code: err.code },
        "[order] event not sent to Meta",
      )
      return { status: "skipped", reason: err.code }
    }
    logger.warn({ ...logged, err }, "[order] could not send the event to Meta")
    return { status: "skipped", reason: "error" }
  }
}

/**
 * Sends a `Purchase` for a member's order once it is confirmed and paid
 * (`sendOrderMetaEvent`).
 */
export const sendOrderPurchaseSignal = (
  order: OrderModel,
): Promise<OrderPurchaseSignal> =>
  isOrderPurchaseDue(order)
    ? sendOrderMetaEvent(
        order,
        "purchase",
        orderPurchaseIdempotencyKey(order.id),
      )
    : Promise.resolve({ status: "skipped", reason: "notDue" })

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
  const [purchase, googleAds, tiktok] = await Promise.all([
    sendOrderPurchaseSignal(order),
    sendOrderGoogleAdsConversion(order),
    sendOrderTiktokPurchase(order),
  ])
  return { purchase, googleAds, tiktok }
}

import type {
  TiktokEventContent,
  TiktokEventPayload,
  TiktokEventUser,
} from "@chatbotx.io/database/partials"
import {
  inboxRepository,
  orderRepository,
  tiktokEventsRepository,
} from "@chatbotx.io/database/repositories"
import type { OrderModel } from "@chatbotx.io/database/types"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import {
  normalizedCapiEmail,
  validCapiPhoneE164,
} from "../meta-conversions/identifier-validity"
import { workspaceService } from "../workspace/service"
import { isTiktokEventsEnabled } from "./service"

/** TikTok's standard event name for a completed sale. */
export const TIKTOK_PURCHASE_EVENT = "Purchase"

/** One order is one TikTok `Purchase`, however often it is asked for. */
export const tiktokOrderEventId = (orderId: string) =>
  `order-purchase-${orderId}`

/** BullMQ job ids contain no `:`. */
export const tiktokSendJobId = (eventRowId: string) =>
  `tiktok-event-send-${eventRowId}`

/** What became of an order's TikTok `Purchase`. */
export type OrderTiktokSignal =
  | { status: "submitted"; eventId: string }
  | { status: "skipped"; reason: string }

type OrderLine = {
  productId: string | null
  variantId: string | null
  sku: string | null
  name: string
  unitPrice: number
  quantity: number
}

/** The buyer as TikTok matches them: SHA-256 of the E.164 phone, the email and the contact id. */
export const hashTiktokUser = async (input: {
  phone: string | null
  email: string | null
  contactId: string | null
  targetCountry: string | null
}): Promise<TiktokEventUser> => {
  const user: TiktokEventUser = {}
  const phone = input.phone
    ? validCapiPhoneE164(input.phone, input.targetCountry)
    : null
  if (phone) {
    user.phone = await sha256Hex(phone)
  }
  const email = input.email ? normalizedCapiEmail(input.email) : null
  if (email) {
    user.email = await sha256Hex(email)
  }
  if (input.contactId) {
    user.external_id = await sha256Hex(input.contactId)
  }
  return user
}

const contentOf = (line: OrderLine): TiktokEventContent => ({
  content_id: line.sku ?? line.variantId ?? line.productId ?? line.name,
  content_name: line.name,
  quantity: line.quantity,
  price: line.unitPrice,
})

/** The `Purchase` TikTok receives for an order. */
export const buildTiktokPurchasePayload = (input: {
  order: Pick<OrderModel, "id" | "number" | "total" | "currency">
  lines: OrderLine[]
  user: TiktokEventUser
  occurredAt: Date
}): TiktokEventPayload => ({
  event: TIKTOK_PURCHASE_EVENT,
  event_time: Math.floor(input.occurredAt.getTime() / 1000),
  event_id: tiktokOrderEventId(input.order.id),
  user: input.user,
  properties: {
    currency: input.order.currency,
    value: input.order.total,
    order_id: String(input.order.number),
    ...(input.lines.length > 0
      ? { content_type: "product", contents: input.lines.map(contentOf) }
      : {}),
  },
})

const isTiktokOrder = async (order: OrderModel): Promise<boolean> => {
  if (!order.inboxId) {
    return false
  }
  const inbox = await inboxRepository.findById({ id: order.inboxId })
  return inbox?.workspaceId === order.workspaceId && inbox.channel === "tiktok"
}

/**
 * Reports a member's confirmed, paid order to the workspace's TikTok pixel as
 * a `Purchase`: only while the platform switch is on and the workspace is
 * connected, for an order from a TikTok conversation (or any order with
 * "send all orders" on) whose buyer has a phone or email TikTok can match.
 *
 * Records the event `pending` and queues its send; once per order (the
 * `(workspaceId, eventId)` key). Best effort: answers `skipped` with a reason,
 * never throws.
 */
export const sendOrderTiktokPurchase = async (
  order: OrderModel,
): Promise<OrderTiktokSignal> => {
  try {
    if (!(await isTiktokEventsEnabled())) {
      return { status: "skipped", reason: "featureDisabled" }
    }
    const connection = await tiktokEventsRepository.findConnection(
      order.workspaceId,
    )
    if (!connection) {
      return { status: "skipped", reason: "notConnected" }
    }
    if (!(connection.sendAllOrders || (await isTiktokOrder(order)))) {
      return { status: "skipped", reason: "notTiktokOrder" }
    }
    const eventId = tiktokOrderEventId(order.id)
    const existing = await tiktokEventsRepository.findEventByEventId({
      workspaceId: order.workspaceId,
      eventId,
    })
    if (existing) {
      return { status: "submitted", eventId: existing.id }
    }
    const [workspace, detail] = await Promise.all([
      workspaceService.findById({ id: order.workspaceId }),
      orderRepository.findDetail({
        workspaceId: order.workspaceId,
        orderId: order.id,
      }),
    ])
    const user = await hashTiktokUser({
      phone: order.customerPhone,
      email: order.customerEmail,
      contactId: order.contactId,
      targetCountry: workspace.targetCountry ?? null,
    })
    if (!(user.phone || user.email)) {
      return { status: "skipped", reason: "noCustomerIdentity" }
    }
    const payload = buildTiktokPurchasePayload({
      order,
      lines: detail?.items ?? [],
      user,
      occurredAt: order.paidAt ?? new Date(),
    })
    const row = await tiktokEventsRepository.insertEvent({
      workspaceId: order.workspaceId,
      orderId: order.id,
      contactId: order.contactId,
      eventId,
      eventName: TIKTOK_PURCHASE_EVENT,
      value: order.total,
      currency: order.currency,
      pixelCode: connection.pixelCode,
      payload,
    })
    if (!row) {
      // Recorded by a concurrent call: that call queued the send.
      const raced = await tiktokEventsRepository.findEventByEventId({
        workspaceId: order.workspaceId,
        eventId,
      })
      return raced
        ? { status: "submitted", eventId: raced.id }
        : { status: "skipped", reason: "error" }
    }
    await enqueueIntegrationJob(
      {
        type: IntegrationJobAction.sendTiktokConversionEvent,
        data: { tiktokConversionEventId: row.id, workspaceId: row.workspaceId },
      },
      { jobId: tiktokSendJobId(row.id) },
    )
    return { status: "submitted", eventId: row.id }
  } catch (err) {
    logger.warn(
      { err, orderId: order.id, workspaceId: order.workspaceId },
      "[order] could not send the purchase to TikTok",
    )
    return { status: "skipped", reason: "error" }
  }
}

import { db } from "@chatbotx.io/database/client"
import {
  WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX,
  WEBHOOK_DELIVERY_RETENTION_DAYS,
  type WebhookDeliveryEventType,
  type WebhookDeliveryStatus,
} from "@chatbotx.io/database/partials"
import {
  claimWebhookDelivery,
  type DueScanCursor,
  type DueWebhookDeliveryPage,
  expireStaleWebhookDeliveries,
  getWebhookDelivery,
  getWebhookDeliveryDueIn,
  getWebhookDeliveryState,
  insertWebhookDeliveryResend,
  listDueWebhookDeliveries,
  listWaitingWebhookDeliveries,
  listWebhookDeliveries,
  recordWebhookDeliveries,
  settleWebhookDelivery,
  userRepository,
  type WaitingWebhookDeliveryPage,
  type WebhookDeliveryDueIn,
  type WebhookDeliveryKey,
  type WebhookDeliveryListRow,
  type WebhookDeliveryResendRefusal,
  type WebhookDeliveryScope,
  type WebhookDeliverySettlement,
  type WebhookDeliveryState,
} from "@chatbotx.io/database/repositories"
import { enqueueWebhookDeliveries } from "@chatbotx.io/worker-config"
import { notFoundException } from "../errors"
import { logger } from "../logger"
import {
  type ButtonTap,
  type PublicMessageSource,
  toPublicMessageContent,
} from "../message/public-content"
import { type WebhookErrorKey, WebhookRequestError } from "./errors"
import {
  buildMessageEventPayload,
  type MessageEventError,
  type MessageEventSender,
  type WebhookSenderType,
} from "./message-event-payload"
import {
  messageSubscriptionCache,
  subscribedWebhookIds,
} from "./message-subscriptions"

const DAY_MS = 24 * 60 * 60 * 1000
/** A row still live this long after creation is failed, so no live row is ever compressed (the chunk policy compresses after 1 day). */
const LIVE_ROW_EXPIRY_MS = 6 * 60 * 60 * 1000
const EXPIRED_ERROR = "Expired before it could be delivered"

type RecordMessageEventBase = {
  channelType: string
  contactId: string
  conversationId: string
  inboxId: string
  message: PublicMessageSource & { id: string }
  occurredAt: Date
  /** The visible button the contact tapped, when the message is one (D3). */
  tap?: ButtonTap
  workspaceId: string
}

/** A message sender as the producer knows it: a member is named here, resolved to a name only when someone listens. */
export type RecordMessageSender = {
  type: WebhookSenderType
  userId: string | null
}

export type RecordMessageEventInput =
  | (RecordMessageEventBase & { event: "read" | "received" })
  | (RecordMessageEventBase & { event: "sent"; sender: RecordMessageSender })
  | (RecordMessageEventBase & { event: "failed"; error: MessageEventError })

const resolveSender = async (
  sender: RecordMessageSender,
): Promise<MessageEventSender> => {
  if (!sender.userId) {
    return { type: sender.type, id: null, name: null }
  }
  const [user] = await userRepository.listNames([sender.userId])
  return { type: sender.type, id: sender.userId, name: user?.name ?? null }
}

const encodeCursor = (cursor: WebhookDeliveryKey): string =>
  btoa(`${cursor.createdAt.toISOString()}|${cursor.id}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")

const decodeBase64Url = (value: string): string | undefined => {
  try {
    return atob(value.replaceAll("-", "+").replaceAll("_", "/"))
  } catch {
    return
  }
}

const CURSOR_PATTERN = /^(\d{4}-[^|]+)\|(\d+)$/

const decodeCursor = (cursor: string): WebhookDeliveryKey => {
  const match = CURSOR_PATTERN.exec(decodeBase64Url(cursor) ?? "")
  const createdAt = new Date(match?.[1] ?? Number.NaN)
  if (!match || Number.isNaN(createdAt.getTime())) {
    throw new WebhookRequestError("invalidCursor")
  }
  return { createdAt, id: match[2] }
}

type WebhookDeliveryHistoryPage = {
  items: WebhookDeliveryListRow[]
  /** Pass it back as `cursor` for the next page; `null` on the last page. */
  nextCursor: string | null
}

const retentionStart = (now: Date): Date =>
  new Date(now.getTime() - WEBHOOK_DELIVERY_RETENTION_DAYS * DAY_MS)

class WebhookDeliveryService {
  /**
   * Records one message event for every webhook that subscribed to it, in its
   * own short main-database transaction (never the message's: messages may
   * live on another database). Call it right AFTER the message write
   * succeeded. Deduped by event id and webhook, so a retried job, an echo or a
   * repeated provider receipt adds nothing. Returns the rows to enqueue after
   * commit; empty when nobody subscribed (the common case: one cache lookup).
   * Throws when the subscription lookup or the insert fails, so the caller
   * decides whether to retry.
   */
  async recordMessageEvent(
    input: RecordMessageEventInput,
  ): Promise<WebhookDeliveryScope[]> {
    const subscriptions = await messageSubscriptionCache.get(input.workspaceId)
    const webhookIds = subscribedWebhookIds(
      subscriptions,
      input.event,
      input.inboxId,
    )
    if (webhookIds.length === 0) {
      return []
    }
    const payload = buildMessageEventPayload({
      event: input.event,
      messageId: input.message.id,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboxId: input.inboxId,
      channelType: input.channelType,
      occurredAt: input.occurredAt,
      content: toPublicMessageContent(input.message, input.tap),
      sender:
        input.event === "sent" ? await resolveSender(input.sender) : undefined,
      error: input.event === "failed" ? input.error : undefined,
    })
    const recorded = await recordWebhookDeliveries(
      {
        eventId: payload.event_id,
        eventType: payload.event,
        payload,
        webhookIds,
        workspaceId: input.workspaceId,
      },
      db,
    )
    return recorded.map((delivery) => ({
      ...delivery,
      workspaceId: input.workspaceId,
    }))
  }

  /** Claims one delivery for a worker (a queue job); `null` when it is taken, not due or finished. */
  async claim(
    input: WebhookDeliveryScope & { claimToken: string; leaseSeconds: number },
  ) {
    return await claimWebhookDelivery(input, db)
  }

  /**
   * Up to `limit` due deliveries for the sweeper to enqueue: a read, not a
   * claim. The consumer claims each one by `(id, createdAt)`.
   */
  async listDue(
    limit: number,
    after?: DueScanCursor,
  ): Promise<DueWebhookDeliveryPage> {
    return await listDueWebhookDeliveries({ after, limit }, db)
  }

  /**
   * Up to `limit` of a webhook's pending rows that are due, oldest first and
   * strictly after `after` (by due time, then id): a read, to wake rows a pause pushed back.
   */
  async listWaiting(input: {
    after?: DueScanCursor
    limit: number
    webhookId: string
    workspaceId: string
  }): Promise<WaitingWebhookDeliveryPage> {
    return await listWaitingWebhookDeliveries(input, db)
  }

  /** Whether the webhook may be sent to now; `null` when it does not exist. */
  async getWebhookState(input: {
    id: string
    workspaceId: string
  }): Promise<WebhookDeliveryState | null> {
    return await getWebhookDeliveryState(input, db)
  }

  /** Status and time left until due on the database clock; `null` when the row does not exist. */
  async getDueIn(
    input: WebhookDeliveryScope,
  ): Promise<WebhookDeliveryDueIn | null> {
    return await getWebhookDeliveryDueIn(input, db)
  }

  /** Fenced by the claim token: `false` means this worker lost the row and must not act on the outcome. */
  async settle(
    input: WebhookDeliveryScope & {
      claimToken: string
      settlement: WebhookDeliverySettlement
    },
  ): Promise<boolean> {
    return await settleWebhookDelivery(input, db)
  }

  /** Fails live rows older than 6 hours (at most `limit`); returns how many. */
  async expireStale(limit: number, now: Date = new Date()): Promise<number> {
    return await expireStaleWebhookDeliveries(
      {
        createdBefore: new Date(now.getTime() - LIVE_ROW_EXPIRY_MS),
        error: EXPIRED_ERROR,
        limit,
      },
      db,
    )
  }

  /** One delivery with its payload, for the history detail. */
  async get(input: WebhookDeliveryScope) {
    const delivery = await getWebhookDelivery(input, db)
    if (!delivery) {
      throw notFoundException("Delivery not found")
    }
    return delivery
  }

  /** A page of the webhook's last 3 days, newest first. */
  async listHistory(input: {
    cursor?: string
    eventType?: WebhookDeliveryEventType
    limit: number
    now?: Date
    status?: WebhookDeliveryStatus
    webhookId: string
    workspaceId: string
  }): Promise<WebhookDeliveryHistoryPage> {
    const limit = Math.max(
      1,
      Math.min(Math.trunc(input.limit), WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX),
    )
    const rows = await listWebhookDeliveries(
      {
        workspaceId: input.workspaceId,
        webhookId: input.webhookId,
        status: input.status,
        eventType: input.eventType,
        cursor: input.cursor ? decodeCursor(input.cursor) : undefined,
        createdAfter: retentionStart(input.now ?? new Date()),
        limit: limit + 1,
      },
      db,
    )
    const items = rows.slice(0, limit)
    const last = items.at(-1)
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    }
  }

  /**
   * Queues a copy of a finished delivery (same event id and payload) for
   * another attempt; the copy uses the webhook's current URL and secret and
   * keeps the same `webhook-id`. Not found: no such delivery, or past
   * retention. Conflict: the delivery is still pending or processing, the
   * webhook is deleted, turned off or disabled, or another copy of the event
   * is still live for that webhook. The row is the source of truth: if the
   * wake-up job cannot be queued the sweeper still delivers it, so that
   * failure is logged and never surfaced as a failed resend.
   */
  async resend(
    input: WebhookDeliveryScope & { now?: Date },
  ): Promise<WebhookDeliveryScope> {
    if (input.createdAt <= retentionStart(input.now ?? new Date())) {
      throw notFoundException("Delivery not found")
    }
    const result = await insertWebhookDeliveryResend(input, db)
    if (result.outcome === "refused") {
      throw resendRefusal(result.reason)
    }
    const resent = {
      ...result.key,
      webhookId: input.webhookId,
      workspaceId: input.workspaceId,
    }
    try {
      await enqueueWebhookDeliveries([resent])
    } catch (err) {
      logger.warn(
        { err, webhookId: input.webhookId },
        "Could not queue a resent webhook delivery; the sweeper will pick it up",
      )
    }
    return resent
  }
}

const resendRefusalKeys: Record<
  Exclude<WebhookDeliveryResendRefusal, "notFound">,
  WebhookErrorKey
> = {
  notTerminal: "deliveryInProgress",
  webhookUnavailable: "webhookUnavailable",
  liveCopyExists: "deliveryAlreadyQueued",
}

const resendRefusal = (reason: WebhookDeliveryResendRefusal): Error =>
  reason === "notFound"
    ? notFoundException("Delivery not found")
    : new WebhookRequestError(resendRefusalKeys[reason])

export const webhookDeliveryService = new WebhookDeliveryService()

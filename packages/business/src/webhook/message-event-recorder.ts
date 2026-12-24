import { toLoggableDatabaseError } from "@chatbotx.io/database/client"
import type { WebhookMessageEvent } from "@chatbotx.io/database/partials"
import { enqueueWebhookDeliveries } from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { messageService } from "../message/service"
import {
  type RecordMessageEventInput,
  type RecordMessageSender,
  webhookDeliveryService,
} from "./delivery-service"
import {
  toMessageEventError,
  webhookSenderTypes,
} from "./message-event-payload"
import {
  messageSubscriptionCache,
  subscribedWebhookIds,
} from "./message-subscriptions"

/**
 * The producers' side of the message webhook events: record the event in its
 * own main-database transaction right AFTER the message write (D1), then wake
 * the delivery queue. Producers that must not fail an accepted send use the
 * best-effort variants; the inbound path uses the strict one so its job retries.
 */

/** Whether any webhook of the workspace listens to the event: one cache lookup, no database read when it is warm. */
export const hasMessageWebhookSubscribers = async (
  workspaceId: string,
  event: WebhookMessageEvent,
  inboxId: string,
): Promise<boolean> =>
  subscribedWebhookIds(
    await messageSubscriptionCache.get(workspaceId),
    event,
    inboxId,
  ).length > 0

/** Records the event and enqueues its deliveries. Throws when the recording fails; an enqueue failure only warns (the sweeper delivers the row). */
export const recordMessageWebhookEvent = async (
  input: RecordMessageEventInput,
): Promise<void> => {
  const deliveries = await webhookDeliveryService.recordMessageEvent(input)
  try {
    await enqueueWebhookDeliveries(deliveries)
  } catch (err) {
    logger.warn(
      { err, event: input.event, messageId: input.message.id },
      "Webhook delivery enqueue failed; the sweeper will deliver it",
    )
  }
}

/** {@link recordMessageWebhookEvent} that never throws: for a send the provider already accepted. */
export const recordMessageWebhookEventBestEffort = async (
  input: RecordMessageEventInput,
): Promise<void> => {
  try {
    await recordMessageWebhookEvent(input)
  } catch (err) {
    logger.warn(
      {
        // A failed query's message carries its parameters (the event payload).
        err: toLoggableDatabaseError(err),
        event: input.event,
        messageId: input.message.id,
        workspaceId: input.workspaceId,
      },
      "Recording a message webhook event failed",
    )
  }
}

/** Who a stored outgoing message was sent by (an echo is `external`, set by its producer instead). */
const senderOf = (message: {
  senderId: string | null
  senderType: string
}): RecordMessageSender => {
  const parsed = webhookSenderTypes.safeParse(message.senderType)
  const type = parsed.success ? parsed.data : "system"
  return { type, userId: type === "user" ? message.senderId : null }
}

type StoredMessageRef = {
  channelType: string
  contactId: string
  conversationId: string
  createdAt: Date | string
  inboxId: string
  messageId: string
  /** When it happened, if the provider said so; defaults to now. */
  occurredAt?: Date
  workspaceId: string
}

/** What a producer that only knows the message by id can announce. */
export type StoredMessageEvent =
  | { event: Exclude<WebhookMessageEvent, "failed" | "received"> }
  | { event: "failed"; error: unknown }

const toStoredMessageInput = (
  base: Omit<RecordMessageEventInput, "event" | "error" | "sender" | "tap">,
  message: Parameters<typeof senderOf>[0],
  kind: StoredMessageEvent,
): RecordMessageEventInput => {
  switch (kind.event) {
    case "failed":
      return {
        ...base,
        event: "failed",
        error: toMessageEventError(kind.error),
      }
    case "sent":
      return { ...base, event: "sent", sender: senderOf(message) }
    case "read":
      return { ...base, event: "read" }
    default: {
      const unreachable: never = kind
      return unreachable
    }
  }
}

/**
 * Records `message_sent` / `message_read` / `message_failed` for a message the sender only knows
 * by id: the row (with its attachments) is read after the subscription check,
 * so a workspace nobody listens to costs a cache lookup and nothing else. For a
 * failure, call it BEFORE the row is deleted. Never throws.
 */
export const recordStoredMessageWebhookEventBestEffort = async (
  ref: StoredMessageRef,
  kind: StoredMessageEvent,
): Promise<void> => {
  try {
    if (
      !(await hasMessageWebhookSubscribers(
        ref.workspaceId,
        kind.event,
        ref.inboxId,
      ))
    ) {
      return
    }
    const message = await messageService.findWithAttachments({
      id: ref.messageId,
      createdAt: new Date(ref.createdAt),
      workspaceId: ref.workspaceId,
    })
    if (!message) {
      return
    }
    const base = {
      channelType: ref.channelType,
      contactId: ref.contactId,
      conversationId: ref.conversationId,
      inboxId: ref.inboxId,
      message,
      occurredAt: ref.occurredAt ?? new Date(),
      workspaceId: ref.workspaceId,
    }
    await recordMessageWebhookEvent(toStoredMessageInput(base, message, kind))
  } catch (err) {
    logger.warn(
      {
        err: toLoggableDatabaseError(err),
        event: kind.event,
        messageId: ref.messageId,
        workspaceId: ref.workspaceId,
      },
      "Recording a message webhook event failed",
    )
  }
}

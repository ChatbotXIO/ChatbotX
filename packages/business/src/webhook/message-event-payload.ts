import {
  WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT,
  type WebhookMessageEvent,
  webhookMessageDeliveryEventTypes,
} from "@chatbotx.io/database/partials"
import { UNKNOWN_ERROR } from "@chatbotx.io/sdk"
import { z } from "zod"
import { publicMessageContentSchema } from "../message/public-content"

/**
 * The envelope of the four message events, in snake_case. `sender` is present on
 * `message_sent` only, `error` on `message_failed` only.
 */
export const webhookSenderTypes = z.enum([
  "bot",
  "user",
  "api",
  "system",
  "external",
])
export type WebhookSenderType = z.infer<typeof webhookSenderTypes>

const senderSchema = z.object({
  type: webhookSenderTypes,
  // An API token has no stored id and an external echo has none at all.
  id: z.string().nullable(),
  name: z.string().nullable(),
})

const errorSchema = z.object({
  // The provider's code (for example WhatsApp 131047); never the raw body.
  code: z.string().nullable(),
  title: z.string(),
})

export const messageEventPayloadSchema = z.object({
  event: webhookMessageDeliveryEventTypes,
  event_id: z.string(),
  occurred_at: z.string(),
  workspace_id: z.string(),
  conversation_id: z.string(),
  contact_id: z.string(),
  channel: z.object({ type: z.string(), inbox_id: z.string() }),
  message: z.object({ id: z.string(), content: publicMessageContentSchema }),
  sender: senderSchema.optional(),
  error: errorSchema.optional(),
})
export type MessageEventPayload = z.infer<typeof messageEventPayloadSchema>
export type MessageEventSender = z.infer<typeof senderSchema>
export type MessageEventError = z.infer<typeof errorSchema>

/** One event id per event and message: the same for every endpoint, retry and resend. */
const messageEventId = (
  event: WebhookMessageEvent,
  messageId: string,
): string =>
  `${WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT[event]}-${messageId}`

/**
 * The `webhook-id` header (Standard Webhooks) of one event sent to one
 * webhook: derived from the event id and the webhook, so it is the same for
 * every automatic retry and every manual resend, and a receiver that already
 * processed it can ignore the repeat. Only for the `webhook-id` header: a
 * queue job id must be the delivery row key `(id, createdAt)`, since a resend
 * is a new row with this same `webhook-id`.
 */
export const webhookMessageId = (eventId: string, webhookId: string): string =>
  `${eventId}-${webhookId}`

/** `error.title` is cut to this many characters; the raw provider body never gets here. */
const ERROR_TITLE_MAX_LENGTH = 256
const ERROR_CODE_MAX_LENGTH = 64

type MessageEventPayloadInput = {
  channelType: string
  contactId: string
  content: MessageEventPayload["message"]["content"]
  conversationId: string
  error?: MessageEventError
  event: WebhookMessageEvent
  inboxId: string
  messageId: string
  occurredAt: Date
  sender?: MessageEventSender
  workspaceId: string
}

export const buildMessageEventPayload = (
  input: MessageEventPayloadInput,
): MessageEventPayload => ({
  event: WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT[input.event],
  event_id: messageEventId(input.event, input.messageId),
  occurred_at: input.occurredAt.toISOString(),
  workspace_id: input.workspaceId,
  conversation_id: input.conversationId,
  contact_id: input.contactId,
  channel: { type: input.channelType, inbox_id: input.inboxId },
  message: { id: input.messageId, content: input.content },
  ...(input.sender && { sender: input.sender }),
  ...(input.error && {
    error: {
      code: input.error.code?.slice(0, ERROR_CODE_MAX_LENGTH) ?? null,
      title: input.error.title.slice(0, ERROR_TITLE_MAX_LENGTH),
    },
  }),
})

const FALLBACK_ERROR_TITLE = "The message could not be delivered"

const providerErrorSchema = z.object({
  code: z.union([z.string(), z.number()]).optional(),
  title: z.string().optional(),
  message: z.string().optional(),
})

/**
 * The public `error` of `message_failed`: the provider's code and a short title,
 * from a parsed send error or a provider's status error. The raw body is never
 * copied; an unknown code (`-1`, `0`, absent) is `null`.
 */
export const toMessageEventError = (error: unknown): MessageEventError => {
  const parsed = providerErrorSchema.safeParse(error)
  const { code, title, message } = parsed.success ? parsed.data : {}
  const isKnownCode =
    code !== undefined &&
    code !== UNKNOWN_ERROR.code &&
    code !== 0 &&
    code !== ""
  return {
    code: isKnownCode ? String(code) : null,
    title: (title || message || FALLBACK_ERROR_TITLE).slice(
      0,
      ERROR_TITLE_MAX_LENGTH,
    ),
  }
}

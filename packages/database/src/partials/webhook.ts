import { zodBigintIdAsString } from "@chatbotx.io/utils/zod"
import z from "zod"

/**
 * The `Condition.type` of the message events of an outbound webhook. It is
 * deliberately not a `triggerEventTypes` value: triggers cannot listen to it,
 * so the trigger condition schema rejects it.
 */
export const WEBHOOK_MESSAGES_CONDITION_TYPE = "messages"

/** The message events a `messages` condition can select. */
export const webhookMessageEvents = z.enum([
  "received",
  "sent",
  "read",
  "failed",
])
export type WebhookMessageEvent = z.infer<typeof webhookMessageEvents>

/**
 * `WebhookDelivery.eventType` of each `messages` condition event. Typed against
 * the template literal so a new event cannot be added to one list and not the other.
 */
export const WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT = {
  received: "message_received",
  sent: "message_sent",
  read: "message_read",
  failed: "message_failed",
} as const satisfies Record<
  WebhookMessageEvent,
  `message_${WebhookMessageEvent}`
>

export const webhookDeliveryEventTypes = z.enum(
  WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT,
)
export type WebhookDeliveryEventType = z.infer<typeof webhookDeliveryEventTypes>

export const webhookDeliveryStatuses = z.enum([
  "pending",
  "processing",
  "succeeded",
  "failed",
  "skipped",
])
export type WebhookDeliveryStatus = z.infer<typeof webhookDeliveryStatuses>

/** Statuses of a delivery that still needs work: the rows the sweeper claims and expires. */
export const LIVE_WEBHOOK_DELIVERY_STATUSES = [
  webhookDeliveryStatuses.enum.pending,
  webhookDeliveryStatuses.enum.processing,
] as const satisfies readonly WebhookDeliveryStatus[]

/** Deliveries stay readable and resendable for this long; the hypertable drops older chunks. */
export const WEBHOOK_DELIVERY_RETENTION_DAYS = 3

/** `WebhookDelivery.lastError` is cut to this many characters. */
export const WEBHOOK_DELIVERY_ERROR_MAX_LENGTH = 1024

export const messagesConditionInboxScopes = z.enum(["all", "selected"])
export type MessagesConditionInboxScope = z.infer<
  typeof messagesConditionInboxScopes
>

/** Inboxes one `selected` `messages` condition may name (bounds the cached subscription set). */
export const MAX_INBOXES_PER_MESSAGES_CONDITION = 500

const hasUniqueValues = (values: readonly string[]): boolean =>
  new Set(values).size === values.length

const messagesEventsField = z
  .array(webhookMessageEvents)
  .min(1)
  .refine(hasUniqueValues, { message: "Events must be unique" })
  .describe(
    "One or more, no repeats: `received` (a contact sent a message → `message_received`), `sent` (the channel accepted a message to a contact → `message_sent`), `read` (the contact read an outgoing message → `message_read`), `failed` (an outgoing message failed for good → `message_failed`).",
  )

/**
 * `value` of a `messages` condition. `inboxScope` is explicit, never inferred
 * from an empty list: `all` covers every inbox of the workspace, including
 * inboxes connected later (`inboxIds` must be empty); `selected` covers only the
 * listed inboxes (at least one, unique), so inboxes connected later are not
 * included even when every current inbox is listed.
 */
export const messagesConditionValueSchema = z.discriminatedUnion("inboxScope", [
  z
    .object({
      events: messagesEventsField,
      inboxScope: z
        .literal(messagesConditionInboxScopes.enum.all)
        .describe(
          '"all": every inbox of the workspace, including inboxes connected later.',
        ),
      inboxIds: z
        .array(zodBigintIdAsString())
        .max(0)
        .describe("Must be empty (`[]`) for `all`."),
    })
    .meta({ title: "All inboxes (inboxScope: all)" }),
  z
    .object({
      events: messagesEventsField,
      inboxScope: z
        .literal(messagesConditionInboxScopes.enum.selected)
        .describe(
          '"selected": only the inboxes in `inboxIds`; inboxes connected later are not included.',
        ),
      inboxIds: z
        .array(zodBigintIdAsString())
        .min(1)
        .max(MAX_INBOXES_PER_MESSAGES_CONDITION)
        .refine(hasUniqueValues, { message: "Inboxes must be unique" })
        .describe(
          `Inbox ids (numeric strings, from \`inboxes.list\`): 1 to ${MAX_INBOXES_PER_MESSAGES_CONDITION}, no repeats.`,
        ),
    })
    .meta({ title: "Only selected inboxes (inboxScope: selected)" }),
])
export type MessagesConditionValue = z.infer<
  typeof messagesConditionValueSchema
>

/** Ties an encrypted signing secret to its webhook: copied to another row it does not decrypt. */
export const webhookSigningSecretAad = (
  workspaceId: string,
  webhookId: string,
): string => `webhook-signing-secret:${workspaceId}:${webhookId}`

/** How long the replaced secret keeps signing after a rotation, so receivers can switch over. */
export const WEBHOOK_SECRET_ROTATION_GRACE_MS = 24 * 60 * 60 * 1000

/** Prefix of every webhook signing secret (Standard Webhooks). */
export const WEBHOOK_SIGNING_SECRET_PREFIX = "whsec_"

/** Most deliveries one history page returns. */
export const WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX = 100

const SIGNING_SECRET_BYTES = 32

/** `whsec_` + base64 of 32 random bytes (Standard Webhooks). */
export const generateWebhookSigningSecret = (): string =>
  WEBHOOK_SIGNING_SECRET_PREFIX +
  btoa(
    String.fromCharCode(
      ...crypto.getRandomValues(new Uint8Array(SIGNING_SECRET_BYTES)),
    ),
  )

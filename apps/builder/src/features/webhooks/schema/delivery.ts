import { adsAttentionEventPayloadSchema } from "@chatbotx.io/business/ads-attention/webhook-payload"
import {
  adsAttentionSummaryReasons,
  WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX,
  webhookDeliveryEventTypes,
  webhookDeliveryStatuses,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { webhookIdSchema } from "./resource"

const HISTORY_PAGE_SIZE_DEFAULT = 50

const DELIVERY_ID_DESCRIPTION =
  "Delivery id, exactly as `webhooks.listDeliveries` returned it (an opaque value: do not build or edit it)."

// `<id>.<createdAt in ms>`: the store keys a delivery by both, so the public id carries both.
const DELIVERY_ID_PATTERN = /^(\d{1,19})\.(\d{1,15})$/

/** The delivery id as it is shown to callers (list and get responses). */
const publicWebhookDeliveryIdSchema = z
  .string()
  .describe(DELIVERY_ID_DESCRIPTION)

/** A delivery id as a caller passes it back, parsed to the stored key; anything else is a 422 at the boundary. */
export const webhookDeliveryIdSchema = z
  .string()
  .regex(DELIVERY_ID_PATTERN, "Invalid delivery id")
  // At most 15 digits of milliseconds is always a safe integer and a valid date.
  .transform((deliveryId) => {
    const [id, createdAtMs] = deliveryId.split(".")
    return { id, createdAt: new Date(Number(createdAtMs)) }
  })
  .describe(DELIVERY_ID_DESCRIPTION)

/** What the schema above parses to: the hypertable key of one delivery. */
export type WebhookDeliveryKey = z.output<typeof webhookDeliveryIdSchema>

export const webhookDeliveryPath = z.object({
  id: webhookIdSchema,
  deliveryId: webhookDeliveryIdSchema,
})

export const listWebhookDeliveriesRequest = z.object({
  id: webhookIdSchema,
  status: webhookDeliveryStatuses
    .optional()
    .describe(
      "Only deliveries in this state: `pending` (waiting for its first or next attempt), `processing`, `succeeded`, `failed` (gave up) or `skipped`.",
    ),
  event: webhookDeliveryEventTypes
    .optional()
    .describe("Only deliveries of this event."),
  cursor: z
    .string()
    .optional()
    .describe(
      "`nextCursor` of the previous page. Omit for the first page. Do not build or modify it.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX)
    .default(HISTORY_PAGE_SIZE_DEFAULT)
    .describe(
      `Deliveries per page, up to ${WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX}.`,
    ),
})
export type ListWebhookDeliveriesRequest = z.infer<
  typeof listWebhookDeliveriesRequest
>

export const publicWebhookDelivery = z.object({
  id: publicWebhookDeliveryIdSchema,
  event: webhookDeliveryEventTypes.describe("The event this delivery carries."),
  eventId: z
    .string()
    .describe(
      "Id of the event, as sent in the payload (`event_id`). The `webhook-id` header is this id and the webhook id joined by a dash (`<eventId>-<webhook id>`). A resend keeps both, so receivers can deduplicate.",
    ),
  status: webhookDeliveryStatuses,
  attemptCount: z.number().int().describe("Attempts made so far."),
  nextAttemptAt: z
    .date()
    .describe("When the next attempt is due (while `pending`)."),
  lastResponseStatus: z
    .number()
    .int()
    .nullable()
    .describe("HTTP status your endpoint answered on the last attempt."),
  lastError: z
    .string()
    .nullable()
    .describe("Why the last attempt failed, when it did."),
  deliveredAt: z.date().nullable(),
  createdAt: z.date(),
})
export type PublicWebhookDelivery = z.infer<typeof publicWebhookDelivery>

export const publicWebhookDeliveryDetail = publicWebhookDelivery.extend({
  payload: z
    .unknown()
    .describe("The exact event body that is sent to your endpoint."),
})
export type PublicWebhookDeliveryDetail = z.infer<
  typeof publicWebhookDeliveryDetail
>

export const listWebhookDeliveriesResponse = z.object({
  items: z.array(publicWebhookDelivery).describe("Newest first."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; `null` on the last."),
})
export type ListWebhookDeliveriesResponse = z.infer<
  typeof listWebhookDeliveriesResponse
>

export const resendWebhookDeliveryResponse = z.object({
  id: publicWebhookDeliveryIdSchema.describe(
    "Id of the new delivery; it appears in `webhooks.listDeliveries`.",
  ),
})

export const webhookSigningSecretResponse = z.object({
  signingSecret: z
    .string()
    .describe(
      "Secret (`whsec_...`) that signs every delivery. Treat it like a password.",
    ),
})

const ATTENTION_SUMMARY_PAGE_SIZE_DEFAULT = 50

export const listAttentionSummaryEventsRequest = z.object({
  id: webhookIdSchema,
  summaryId: zodBigintAsString().describe(
    "`summary.id` of an `attention_summary` delivery.",
  ),
  cursor: z
    .string()
    .optional()
    .describe(
      "`nextCursor` of the previous page. Omit for the first page. Do not build or modify it.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX)
    .default(ATTENTION_SUMMARY_PAGE_SIZE_DEFAULT)
    .describe(
      `Transitions per page, up to ${WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX}.`,
    ),
})

export const listAttentionSummaryEventsResponse = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        reason: adsAttentionSummaryReasons.describe(
          '"parent": an open accountUnavailable/reconnect item of the account hid this opening; "limit": over 20 openings of the account in the window; "opening": a resolution whose opening was summarized.',
        ),
        parentEpisodeId: z
          .string()
          .nullable()
          .describe(
            'Episode of the account-level item that hid it (reason "parent"), else null.',
          ),
        event: adsAttentionEventPayloadSchema.describe(
          "The envelope this transition would have been sent with alone (`attention_opened` / `attention_resolved`).",
        ),
      }),
    )
    .describe("In the order they joined the summary."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; `null` on the last."),
})

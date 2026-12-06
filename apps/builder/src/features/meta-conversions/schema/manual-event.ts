import {
  metaCapiFailureReasons,
  metaCapiSupportStates,
} from "@chatbotx.io/business"
import { capiConnectionStates } from "@chatbotx.io/business/meta-conversions/connection-state"
import {
  adsConversionEventTypeSchema,
  metaCapiStatusSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  metaCapiManualSignals,
  metaCapiTestEventCodeSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { MAX_IDEMPOTENCY_KEY_LENGTH } from "@/lib/idempotency/constants"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"

const manualEventNames = metaCapiManualSignals.map((signal) => signal.eventName)

const manualSignalNeeds = metaCapiManualSignals
  .map(
    (signal) =>
      `${signal.eventName} needs ${signal.input === "orderValue" ? "`value`" : "`email` or `phone`"}`,
  )
  .join("; ")

const manualEventNameSchema = z
  .literal(manualEventNames)
  .describe(`Event to send. ${manualSignalNeeds}.`)

const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_IDEMPOTENCY_KEY_LENGTH)

/** The one status shape both operations return; never carries user data or the raw error. */
const eventStatusFields = {
  id: zodBigintAsString().describe(
    "Event id. Pass it to `metaCapiEvents.get` to read the stored outcome again.",
  ),
  eventName: z.string().describe("The event that was requested."),
  status: metaCapiStatusSchema.describe(
    "`sent` reached Meta. `failed` and the `skipped_*` values are final and come with a `failureReason`; the event did not reach Meta, except `failed` with `outcomeUnknown`, which may have. `sending` means the send has not finished: it appears when an `idempotencyKey` replay arrives while the first request is still running, when the request crashed mid-send (it then ends as `failed` with `outcomeUnknown` within about 15 minutes), or on a first response when saving the outcome failed after the send started. Read the event again with `metaCapiEvents.get` and do not resend.",
  ),
  failureReason: z
    .enum(metaCapiFailureReasons)
    .nullable()
    .describe(
      "Why the event did not reach Meta, or null after `sent` (and while `sending`). `deliveryFailed`: Meta refused it or could not be reached, so it was not sent and is not retried: send again with a new `idempotencyKey`. `notConnected` / `noClickId`: the Conversions API is not connected, or the WhatsApp contact has no ad click. `outcomeUnknown`: the request to Meta got no answer, so Meta may already have received the event: check Events Manager and do not resend blindly (Meta does not de-duplicate these events). `expired`: only for events not sent by hand.",
    ),
  orderId: z
    .string()
    .nullable()
    .describe(
      "The `orderId` the event was sent with, or null when none was given.",
    ),
  createdAt: z.date().describe("When the event was requested."),
}

const sentAtField = z
  .date()
  .nullable()
  .describe("When Meta accepted the event, or null if it did not.")

/** The friendly events a chat customer can be reported with; `custom` exists only on the in-store route. */
const friendlyEventSchema = adsConversionEventTypeSchema.describe(
  "The same event by its friendly name, instead of the Meta `eventName`: `purchase`, `lead`, `orderCreated`, `orderShipped`, `orderDelivered`, `orderCanceled` or `orderReturned`. It is mapped to the Meta name for the contact's channel (`lead` is `LeadSubmitted`). Send exactly one of `eventName` and `event`. `custom` events exist only in `conversionEvents.send`.",
)

const createMetaCapiEventShape = z.object({
  identifier: publicContactIdentifier,
  inboxId: zodBigintAsString()
    .optional()
    .describe(
      "Inbox (channel) to send the signal through. Get it from `inboxes.list`. Omit for the contact's most recent inbox. Only Messenger, Instagram and WhatsApp inboxes with a connected Conversions API can send one.",
    ),
  eventName: manualEventNameSchema
    .optional()
    .describe(
      `Event to send by its Meta name. Send exactly one of \`eventName\` and \`event\`. ${manualSignalNeeds}.`,
    ),
  event: friendlyEventSchema.optional(),
  orderNumber: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "The number of an order of this workspace (`orders.list`): its value, currency, order id and products fill the event, so do not send `value`, `currency` or `orderId` with it. An unknown number is `orderNotFound`.",
    ),
  dryRun: z
    .boolean()
    .optional()
    .describe(
      "True checks everything a send would check and reports `ready` with the `issues` that would stop it, without storing, reserving an `idempotencyKey` or sending anything. Not allowed together with an `Idempotency-Key` header. A bad value, currency or identifier is still refused as in a real send.",
    ),
  occurredAt: z.coerce
    .date()
    .optional()
    .describe(
      "ISO 8601 time the event happened. Never in the future and at most 7 days back (Meta's limit for chat events). Omit it to date the event now, or by when the order reached this status when `orderNumber` is given.",
    ),
  testEventCode: metaCapiTestEventCodeSchema
    .optional()
    .describe(
      "The code Events Manager shows under Test events. The event is sent to Meta with a test code (also shown in Test events; Meta may use it for ad measurement): nothing is stored or counted in this workspace and the code is never kept. Use test codes only for testing. Ignored with `dryRun`.",
    ),
  value: z
    .union([z.string(), z.number()])
    .optional()
    .describe(
      'Order value, a positive plain decimal such as 19.99 or "19.99" (no thousands separators). Required by the order events (Purchase, OrderCreated, OrderShipped, OrderDelivered, OrderCanceled, OrderReturned), ignored by LeadSubmitted.',
    ),
  currency: z
    .string()
    .optional()
    .describe(
      "3-letter ISO 4217 currency of `value`, such as USD. Omit to use the workspace's default currency (from its target country).",
    ),
  orderId: z
    .string()
    .optional()
    .describe(
      "Your own id of the order, 1 to 200 characters, sent to Meta as `order_id`. Optional, for the order events only (Purchase, OrderCreated, OrderShipped, OrderDelivered, OrderCanceled, OrderReturned); ignored by LeadSubmitted. Send the same `orderId` on every event of one order so Meta can link its lifecycle (created, shipped, delivered, canceled, returned). Meta does not de-duplicate on it: sending the same event twice still counts twice.",
    ),
  email: z
    .string()
    .optional()
    .describe(
      "Customer email for LeadSubmitted. Needs this or `phone`. It is hashed before it leaves the server and is never returned.",
    ),
  phone: z
    .string()
    .optional()
    .describe(
      "Customer phone for LeadSubmitted. Needs this or `email`. International (+84...) or local format, which is read with the workspace's target country. Hashed before it leaves the server and never returned.",
    ),
  idempotencyKey: idempotencyKeySchema
    .optional()
    .describe(
      "Up to 255 characters. Repeating a request with the same key returns the first event (`duplicate: true`) instead of sending another one; keys are per channel (Messenger, Instagram, WhatsApp): the same key with a different payload, or for another inbox of the same channel, is a 409, and the same key on another channel sends a new event. Omit it and every call sends a new event. The `Idempotency-Key` header is equally durable when no body key is given (scoped to the calling token); the body key wins when both are sent.",
    ),
})

/** Exactly one of the Meta name and the friendly name; a schema error, as a missing `eventName` always was. */
export const createMetaCapiEventRequest = createMetaCapiEventShape.refine(
  ({ eventName, event }) => (eventName === undefined) !== (event === undefined),
  { message: "Send exactly one of eventName or event.", path: ["event"] },
)

const sentEventResponse = z.object({
  dryRun: z
    .literal(false)
    .describe("The event was sent for real (see `status`), not only checked."),
  ...eventStatusFields,
  duplicate: z
    .boolean()
    .describe(
      "True when `idempotencyKey` matched an earlier request: nothing was sent now, and the fields are that earlier request's stored outcome.",
    ),
  sentAt: sentAtField,
})

const checkedEventResponse = z.object({
  dryRun: z
    .literal(true)
    .describe("The request was only checked: nothing was stored or sent."),
  ready: z
    .boolean()
    .describe("Whether the same request, sent for real, would go out."),
  issues: z
    .array(z.object({ code: z.string(), message: z.string() }))
    .describe("Why it would not go out; empty when `ready`."),
  testSent: z
    .literal(true)
    .optional()
    .describe(
      "Present when `testEventCode` was sent: the event reached Meta Test Events (nothing stored or counted in this workspace). `dryRun` is true for compatibility because no event was stored in this workspace; a real event was sent to Meta.",
    ),
})

export const createMetaCapiEventResponse = z.discriminatedUnion("dryRun", [
  sentEventResponse,
  checkedEventResponse,
])

export const getMetaCapiEventRequest = z.object({
  id: zodBigintAsString().describe(
    "Event id returned by `metaCapiEvents.create`. Only events sent by hand (Inbox or this API) can be read.",
  ),
})

export const getMetaCapiEventResponse = z.object({
  ...eventStatusFields,
  sentAt: sentAtField,
})

/** The Inbox popover's read: whether and how a signal can be sent for one conversation. */
export const conversationSignalStateRequest = z.object({
  workspaceId: zodBigintAsString(),
  conversationId: zodBigintAsString(),
})

export const conversationSignalStateResponse = z.object({
  support: z.enum(metaCapiSupportStates),
  connection: z.enum(capiConnectionStates),
  testMode: z.boolean(),
  canSend: z
    .boolean()
    .describe(
      "Whether the caller holds the `conversions` permission the send needs.",
    ),
  defaultCurrency: z.string(),
  integrationId: zodBigintAsString().nullable(),
  customerIdentifier: z
    .string()
    .nullable()
    .describe("The contact's phone, else email: prefills the Lead identifier."),
  inbox: z.object({
    id: zodBigintAsString(),
    channel: z.string(),
  }),
})

/** The Inbox popover's submission; the conversation and workspace are bound arguments. */
export const sendManualCapiEventSchema = z.object({
  eventName: manualEventNameSchema,
  value: z.string().trim().optional(),
  currency: z.string().trim().optional(),
  orderId: z.string().trim().optional(),
  email: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  idempotencyKey: idempotencyKeySchema,
})

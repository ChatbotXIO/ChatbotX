import {
  alreadySentSchema,
  CONVERSION_EVENTS_DEFAULT_PAGE_SIZE,
  CONVERSION_EVENTS_MAX_PAGE_SIZE,
  conversionEventItemSchema,
  listConversionEventsInput,
  MAX_OFFLINE_EVENTS_PER_CALL,
  sendOfflineEventsInput,
} from "@chatbotx.io/business"
import { conversionMatchedAsSchema } from "@chatbotx.io/database/partials"
import { metaCapiStatusSchema } from "@chatbotx.io/database/schema"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { publicOrderListItemResource } from "@/features/orders/schema/public"

/** `mc_` / `ac_` / `ga_` / `tt_` plus a bigint id. */
const MAX_EVENT_PUBLIC_ID_LENGTH = 40

const eventFilters = listConversionEventsInput.shape

/** The filters Overview and the events list share; the same words in both. */
export const conversionFilterShape = {
  platform: eventFilters.platform.describe(
    "Only this platform: `meta`, `google` or `tiktok`.",
  ),
  destinationKey: eventFilters.destinationKey.describe(
    "Only this destination. Get the key from `conversionDestinations.list` (`destinationKey`).",
  ),
  event: eventFilters.event.describe(
    "Only this event: a name like `purchase`, `lead` or `orderShipped` (a Meta name such as `LeadSubmitted` also works). `custom` lists every event with a free name of your own, whatever that name is.",
  ),
  source: eventFilters.source.describe(
    "Only events that came from this origin, for example `autoSend`, `manual`, `import` or `offline`.",
  ),
}

export const listConversionEventsRequest = listConversionEventsInput
  // A token reads everything of the workspace, so its search may match email and phone.
  .omit({ workspaceId: true, includeEmailAndPhone: true, rangeDays: true })
  .extend({
    ...conversionFilterShape,
    status: eventFilters.status.describe(
      "Only this status: `queued`, `sent`, `processing` (Google is still handling it), `failed` or `skipped`.",
    ),
    destinationKeys: eventFilters.destinationKeys.describe(
      "Only these destinations (at most 50); with `destinationKey` the union of both. Get the keys from `conversionDestinations.list`.",
    ),
    importId: eventFilters.importId.describe(
      "Only the events this import made. Get the id from `conversionEvents.listImports`.",
    ),
    ruleId: eventFilters.ruleId.describe(
      "Only the events this Auto send rule made. Get the id from `ads.listRules`.",
    ),
    search: eventFilters.search.describe(
      "Customer name, email or phone, or an order number. At least 3 characters (a whole order number may be shorter); a term that matches too many customers is refused with `searchTooBroad`.",
    ),
    from: z.coerce
      .date()
      .optional()
      .describe(
        "ISO 8601 start of the range (inclusive). Defaults to 30 days before `to`; at most 13 months back.",
      ),
    to: z.coerce
      .date()
      .optional()
      .describe("ISO 8601 end of the range (inclusive). Defaults to now."),
    limit: eventFilters.limit.describe(
      `Events per page, up to ${CONVERSION_EVENTS_MAX_PAGE_SIZE}. Defaults to ${CONVERSION_EVENTS_DEFAULT_PAGE_SIZE}.`,
    ),
    cursor: eventFilters.cursor.describe(
      "`nextCursor` of the previous page, with the same filters. Omit for the first page.",
    ),
  })

/** The Events page's request: the public one plus a range given in days, resolved in the workspace time zone. */
export const listConversionEventsPageRequest =
  listConversionEventsRequest.extend({ rangeDays: eventFilters.rangeDays })

/** The filters of the events list, as the client passes them (the workspace comes from the route). */
export type ListConversionEventsInput = Omit<
  z.input<typeof listConversionEventsPageRequest>,
  "cursor"
>

export const listConversionEventsResponse = z.object({
  data: z
    .array(conversionEventItemSchema)
    .describe("Events on this page, newest first."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as `cursor` for the next page; null on the last page."),
})

export const conversionEventIdParams = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(MAX_EVENT_PUBLIC_ID_LENGTH)
    .describe(
      "Event id (`mc_…`, `ac_…` or `ga_…`). Get it from `conversionEvents.list`.",
    ),
})

/** What a retry or a resend did: the event now waiting to go out. */
export const conversionEventActionResponse = z.object({
  id: z
    .string()
    .describe(
      "Id of the event now waiting to be sent: the same event (`mc_…` or `ga_…`) for a retry, the new `mc_…` copy for a resend.",
    ),
  status: metaCapiStatusSchema.describe(
    "`pending` for the event just queued. After a resend that repeated an earlier `idempotencyKey` (`duplicate: true`) it is the first copy's current status.",
  ),
  enqueued: z
    .boolean()
    .describe(
      "False when the send job could not be queued; the event stays pending and is sent shortly by the background sweep.",
    ),
  duplicate: z
    .boolean()
    .describe(
      "True when this resend repeated an earlier `idempotencyKey`: no new copy was made and nothing was queued. Always false for a retry.",
    ),
})

/** A resend names the event in the path; its optional key makes a repeated request safe. */
export const resendConversionEventRequest = conversionEventIdParams.extend({
  idempotencyKey: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "Up to 255 characters. Repeating the resend of this event with the same key returns the first copy (`duplicate: true`) instead of making another, even after the generic `Idempotency-Key` replay has expired; another key makes another copy. The `Idempotency-Key` header is equally durable when no body key is given (scoped to the calling token); the body key wins when both are sent. Without either, every call makes a new copy, so a retried request can send twice.",
    ),
})

const sendFields = sendOfflineEventsInput.shape

export const sendConversionEventsRequest = z.object({
  destinationKey: sendFields.destinationKey.describe(
    "Where to send. Get the key from `conversionDestinations.list`. Optional when the workspace has exactly one connected Meta destination; with several, the call fails with `destinationRequired` listing the valid keys.",
  ),
  dryRun: sendFields.dryRun.describe(
    "True checks every event and reports what would happen (`created`, `replayed` or `rejected`) without storing or sending anything and without reserving any `eventId`.",
  ),
  testEventCode: sendFields.testEventCode.describe(
    "The code Meta Events Manager shows under Test events. The events go to Meta and also appear in Test events. Meta may use them for targeting and ad measurement. Nothing is stored in this workspace, and the code is never kept. Use test codes only for testing.",
  ),
  events: sendFields.events.describe(
    `The events to send, at most ${MAX_OFFLINE_EVENTS_PER_CALL} per call. Each event gets its own result, and one bad event never fails the others.`,
  ),
})

const eventResultSchema = z.object({
  index: z.number().int().describe("Position of the event in `events`."),
  eventId: z
    .string()
    .nullable()
    .describe(
      "The key that makes this event safe to resend: yours, one derived from the order, or a generated one. Null when the event was refused before it had one.",
    ),
  status: z
    .enum(["created", "replayed", "rejected", "alreadySent"])
    .describe(
      "`created` is a new event, `replayed` is the same event sent before, `alreadySent` means this order's event was already sent to the destination (see `alreadySent`; nothing was stored), `rejected` carries `error`.",
    ),
  alreadySent: alreadySentSchema
    .optional()
    .describe(
      "On an `alreadySent` result: who sent the order's event before and as which event. Resend that event with `conversionEvents.resend` to send it again on purpose.",
    ),
  id: z
    .string()
    .optional()
    .describe(
      "`mc_…` id of the stored event; read it with `conversionEvents.get`. Absent for a refused, dry-run or test-code event.",
    ),
  deduplicated: z
    .boolean()
    .optional()
    .describe(
      "False when neither `eventId` nor an order id was given, so sending the same call again may create another conversion.",
    ),
  matchedAs: conversionMatchedAsSchema
    .optional()
    .describe(
      "`chat` when the customer has a conversation with the destination, `inStore` for an in-store sale.",
    ),
  destinationKey: z
    .string()
    .optional()
    .describe(
      "On a `replayed` result: the destination whose event this is, when another destination of the same Meta resource stored it (WhatsApp numbers of one business account share their `eventId`s).",
    ),
  testSent: z
    .literal(true)
    .optional()
    .describe("The event went to Meta Test Events with `testEventCode`."),
  error: z
    .object({ code: z.string(), message: z.string() })
    .optional()
    .describe(
      "Why a rejected event was refused. A code such as `idempotencyConflict` (the `eventId` was used for different content) says how to fix it.",
    ),
})

export const sendConversionEventsResponse = z.object({
  destinationKey: z
    .string()
    .describe("The destination the events were sent to."),
  dryRun: z.boolean(),
  results: z
    .array(eventResultSchema)
    .describe("One result per event, in the order of `events`."),
  readiness: z
    .object({
      ready: z.boolean(),
      issues: z.array(
        z.object({
          code: z.string(),
          message: z.string(),
          index: z.number().int().optional(),
        }),
      ),
    })
    .optional()
    .describe("Only with `dryRun`: whether the call would go out as sent."),
})

const MAX_CONTACT_ORDERS = 10

export const conversionContactParams = z.object({
  contactId: zodBigintIdAsString().describe(
    "The customer whose latest orders to read.",
  ),
})

/** What the Send event dialog needs of an order to let a seller pick it: its number and what it is worth. */
const contactOrderResource = publicOrderListItemResource.pick({
  id: true,
  number: true,
  status: true,
  total: true,
  currency: true,
  createdAt: true,
  itemCount: true,
})

export const listContactOrdersResponse = z.object({
  data: z.array(contactOrderResource).max(MAX_CONTACT_ORDERS),
})
export const contactDestinationResponse = z.object({
  destinationKey: z
    .string()
    .nullable()
    .describe(
      "Where an event about this customer would be sent; null when their channel is not one Conversions API covers (see `blocker`).",
    ),
  conversationId: z
    .string()
    .describe(
      "The conversation that decided it: the customer's latest, for a link to the Inbox.",
    ),
  blocker: z
    .enum(["noClickId", "channelUnsupported"])
    .nullable()
    .describe(
      "Why no event can go out for this customer through that destination, whatever the event: `noClickId` is a WhatsApp customer who did not come from a click-to-WhatsApp ad, `channelUnsupported` a customer on a channel Meta's Conversions API does not cover (Telegram, Zalo, LINE, webchat, email, TikTok). Null when nothing stands in the way.",
    ),
})

export const CONTACT_ORDERS_LIMIT = MAX_CONTACT_ORDERS

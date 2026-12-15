import {
  type ChannelType,
  CONVERSION_RAW_RETENTION_MONTHS,
  channelTypes,
  conversionEventPlatforms,
  conversionFilterSources,
  conversionMatchedAsSchema,
  conversionSources,
  conversionStatuses,
} from "@chatbotx.io/database/partials"
import {
  adsConversionEventTypeSchema,
  adsConversionEventTypeValues,
} from "@chatbotx.io/database/schema"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import type { PurchaseContentItem } from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { adsConversionRuleAnyTriggerSchema } from "../ads-conversion/schema"
import {
  conversionDestinationKindSchema,
  destinationKeySchema,
} from "./destination-key"
import { conversionFailureCodes } from "./failure"

export {
  type ConversionDestinationKind,
  conversionDestinationKindSchema,
  destinationKeySchema,
} from "./destination-key"

/** Default window of the events list and Overview. */
export const CONVERSIONS_DEFAULT_RANGE_DAYS = 30
/** The raw history is kept this long, so no read reaches further back. */
export const CONVERSIONS_MAX_RANGE_MONTHS = CONVERSION_RAW_RETENTION_MONTHS
export const CONVERSION_EVENTS_DEFAULT_PAGE_SIZE = 30
export const CONVERSION_DESTINATIONS_DEFAULT_PAGE = 30
/** A workspace-local day, `YYYY-MM-DD`. */
export const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const CONVERSION_EVENTS_MAX_PAGE_SIZE = 100
export const CONVERSION_SEARCH_MIN_LENGTH = 3
/** Most destinations one events read can name. */
export const CONVERSION_EVENTS_MAX_DESTINATION_KEYS = 50
/** A search that names more customers than this is too broad to read the history by. */
export const CONVERSION_SEARCH_MAX_CONTACTS = 200

/** Upper bound of `rangeDays`: a day count past 13 months is `invalidRange` anyway. */
export const MAX_RANGE_DAYS = 400

export const listConversionEventsInput = z.object({
  workspaceId: z.string(),
  /** Inclusive lower bound of `occurredAt`; default 30 days before `to`. */
  from: z.date().optional(),
  /**
   * The last N workspace days (counted in the workspace time zone, like
   * Overview), instead of a `from` built from the caller's own clock. Ignored
   * when `from` is given.
   */
  rangeDays: z.number().int().min(1).max(MAX_RANGE_DAYS).optional(),
  /** Inclusive upper bound of `occurredAt`; default now. */
  to: z.date().optional(),
  platform: conversionEventPlatforms.optional(),
  destinationKey: destinationKeySchema.optional(),
  /** Several destinations at once; with `destinationKey` the union of both. */
  destinationKeys: z
    .array(destinationKeySchema)
    .max(CONVERSION_EVENTS_MAX_DESTINATION_KEYS)
    .optional(),
  /** Only the events a conversion import made. */
  importId: zodBigintIdAsString().optional(),
  /** Only the events an Auto send rule made. */
  ruleId: zodBigintIdAsString().optional(),
  /** A normalized event (`purchase`, `lead`, ...) or a Meta event name. */
  event: z.string().optional(),
  source: conversionFilterSources.optional(),
  status: conversionStatuses.optional(),
  /**
   * Customer name, email or phone, or an order number: matched against the
   * customers and orders of the workspace, then read by their ids. At least 3
   * characters (a number may be shorter); a term that names more than
   * `CONVERSION_SEARCH_MAX_CONTACTS` customers is refused as `searchTooBroad`.
   */
  search: z.string().trim().min(1).max(100).optional(),
  /** Whether a term may match a customer's email or phone; false for a member without that permission. */
  includeEmailAndPhone: z.boolean(),
  cursor: z.string().optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(CONVERSION_EVENTS_MAX_PAGE_SIZE)
    .default(CONVERSION_EVENTS_DEFAULT_PAGE_SIZE),
})
export type ListConversionEventsInput = z.input<
  typeof listConversionEventsInput
>

/**
 * One event of any platform and store as a store reader holds it: ids and raw
 * values, no names. Internal; `conversionEventItemSchema` is what callers get.
 */
export type ConversionEventRecord = {
  /** `mc_<id>`, `ac_<id>`, `ga_<id>` or `tt_<id>`. */
  id: string
  platform: z.infer<typeof conversionEventPlatforms>
  destinationKey: string
  channel: ChannelType
  event: string
  providerEventName: string
  source: z.infer<typeof conversionSources>
  rawSource: string
  status: z.infer<typeof conversionStatuses>
  /** The raw store status of a skipped event (`skipped_no_identity`, ...); null otherwise. */
  statusReason: string | null
  value: string | null
  currency: string | null
  contactId: string | null
  contactInboxId: string | null
  matchedAs: z.infer<typeof conversionMatchedAsSchema> | null
  orderId: string | null
  externalOrderId: string | null
  importId: string | null
  /** The row of the import file the event came from; null when the store did not keep it. */
  importRow: number | null
  ruleId: string | null
  flowId: string | null
  createdById: string | null
  resendOfId: string | null
  isTest: boolean
  attempts: number
  adId: string | null
  occurredAt: Date
  receivedAt: Date
  /** When the event was created; `receivedAt` for a row whose history did not keep it. */
  createdAt: Date
  sentAt: Date | null
  errorCode: string | null
  /** The order lines the event carried; null when it carried none. */
  products: PurchaseContentItem[] | null
}

/**
 * The events of Meta and Auto send are the internal events or a free-named
 * `custom` one; a Google Ads conversion is `googleConversion` (its own action
 * name is `eventName`), and a TikTok event `tiktokEvent` (TikTok's event name,
 * such as `Purchase`, is `eventName`).
 */
export const conversionEventNameSchema = z.enum([
  ...adsConversionEventTypeValues,
  "custom",
  "googleConversion",
  "tiktokEvent",
])

/** Why an event did not go out; the code is stable, the message says how to fix it. */
export const conversionFailureSchema = z.object({
  code: z.enum(conversionFailureCodes),
  message: z.string(),
})

/** A destination named by a list item: its key, what it is, and its name. */
export const conversionDestinationRefSchema = z.object({
  key: z.string(),
  kind: conversionDestinationKindSchema,
  /** Null when the destination was deleted. */
  name: z.string().nullable(),
})
export type ConversionDestinationRef = z.infer<
  typeof conversionDestinationRefSchema
>

/** One event, described by itself: names instead of ids, no email or phone. */
export const conversionEventItemSchema = z.object({
  /** `mc_<id>`, `ac_<id>`, `ga_<id>` or `tt_<id>`. */
  id: z.string(),
  platform: conversionEventPlatforms,
  destination: conversionDestinationRefSchema,
  channel: channelTypes,
  event: conversionEventNameSchema,
  /** The name the platform knows the event by (the free name of a `custom` event). */
  eventName: z.string(),
  source: conversionSources,
  /** The flow, import file or member behind the event; `API` for a call without a member. Null for an Auto send event (see `rule`). */
  sourceLabel: z.string().nullable(),
  /** The Auto send rule an event came from, as data the UI words itself; null for any other origin or a deleted rule. */
  rule: z
    .object({
      id: z.string(),
      eventType: adsConversionEventTypeSchema,
      trigger: adsConversionRuleAnyTriggerSchema,
    })
    .nullable(),
  rawSource: z.string(),
  status: conversionStatuses,
  failure: conversionFailureSchema.nullable(),
  value: z.string().nullable(),
  currency: z.string().nullable(),
  customer: z.object({
    contactId: z.string().nullable(),
    name: z.string().nullable(),
    matchedAs: conversionMatchedAsSchema.nullable(),
  }),
  orderId: z.string().nullable(),
  externalOrderId: z.string().nullable(),
  importId: z.string().nullable(),
  ruleId: z.string().nullable(),
  flowId: z.string().nullable(),
  createdById: z.string().nullable(),
  resendOfId: z.string().nullable(),
  isTest: z.boolean(),
  attempts: z.number().int(),
  adId: z.string().nullable(),
  occurredAt: z.date(),
  receivedAt: z.date(),
  sentAt: z.date().nullable(),
})
export type ConversionEventItem = z.infer<typeof conversionEventItemSchema>

/** Why Retry or Send as new event is not offered for an event; stable codes the UI words itself. */
export const conversionEventActionRefusals = [
  "notMetaEvent",
  "notFailed",
  "outcomeUnknown",
  "tooOld",
  "pastRetryWindow",
  "stillSending",
  "testEvent",
  "destinationNotConnected",
  "orderEventSentAgain",
  "resentAsCopy",
  "alreadyRetrying",
  "resendRaced",
  "copyGone",
  "contactNotAccessible",
  "assignedContactsOnly",
  "superAdminOnly",
  "notFound",
] as const
export const conversionEventActionRefusalSchema = z.enum(
  conversionEventActionRefusals,
)
export type ConversionEventActionRefusal = z.infer<
  typeof conversionEventActionRefusalSchema
>

/** Whether an action is offered now; `reason` says why not. */
export const conversionEventActionSchema = z.object({
  allowed: z.boolean(),
  reason: conversionEventActionRefusalSchema.optional(),
})

/**
 * One event with what only its own page needs: the order lines, the raw error
 * text, the import row, the copies a resend made, and whether Retry and Send as
 * new event are open right now (decided by the rules the actions themselves
 * apply). Returned by `getEvent`; lists carry the lighter item.
 */
export const conversionEventDetailSchema = conversionEventItemSchema.extend({
  products: z
    .array(
      z.object({
        id: z.string(),
        quantity: z.number(),
        itemPrice: z.number(),
      }),
    )
    .describe("The order lines the event carried; empty when it had none."),
  errorCode: z
    .string()
    .nullable()
    .describe(
      "The stable failure code of a failed or skipped event (the same value as `failure.code`), null otherwise. The platform's own error text is never returned.",
    ),
  importRow: z
    .number()
    .int()
    .nullable()
    .describe(
      "The row of the import file this event came from; null for another origin or when the row was not kept.",
    ),
  createdAt: z
    .date()
    .describe(
      "When the event was created, before it was sent; `receivedAt` for an old event whose creation time was not kept.",
    ),
  conversationId: z
    .string()
    .nullable()
    .describe(
      "The customer's latest conversation, for a link to the Inbox; null when the customer has no contact or never chatted.",
    ),
  resentAs: z
    .array(z.string())
    .describe(
      "Ids (`mc_…`) of the copies a resend made, newest first (at most 20; a copy already archived is not listed).",
    ),
  actions: z.object({
    retry: conversionEventActionSchema,
    resend: conversionEventActionSchema,
  }),
})
export type ConversionEventDetail = z.infer<typeof conversionEventDetailSchema>

/** Where a page ended: one position for every store, since all three order by `(occurredAt, id)`. */
export const conversionEventsCursorSchema = z.object({
  v: z.literal(1),
  /** Range start and end (ms), so a later page needs no `from`/`to`. */
  s: z.number().int(),
  u: z.number().int(),
  /** `occurredAt` (ms) of the last item returned. */
  t: z.number().int(),
  /** Public id of the last item returned. */
  id: z.string(),
  /** Hash of the range and filters the cursor was issued for. */
  h: z.string(),
})
export type ConversionEventsCursor = z.infer<
  typeof conversionEventsCursorSchema
>

/** Which part of an aggregate answered, and how. */
export const conversionReadSourceSchema = z.object({
  part: z.enum(["history", "inFlight", "googleAds", "tiktok", "destinations"]),
  status: z.enum(["ok", "error"]),
  errorCode: z.string().optional(),
})
export type ConversionReadSource = z.infer<typeof conversionReadSourceSchema>

/** A list page; `sources[]` is empty for a list that reads one part. */
export type ConversionEventsPage = {
  items: ConversionEventItem[]
  nextCursor: string | null
}

/** Who made a change: a signed-in member (by name), or an API token. */
export const conversionActorSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("member"), name: z.string() }),
    z.object({ kind: z.literal("api") }),
  ])
  .nullable()
export type ConversionActor = z.infer<typeof conversionActorSchema>

/**
 * The actor a rule or an import shows. `via` is the marker written when the
 * change was saved; it is the only thing that says "API": a legacy row (no
 * marker) or a member who has since been deleted has no known actor (null),
 * never "API".
 */
export const resolveConversionActor = (
  via: "member" | "api" | null | undefined,
  memberName: string | null,
): ConversionActor => {
  if (via === "api") {
    return { kind: "api" }
  }
  return via === "member" && memberName
    ? { kind: "member", name: memberName }
    : null
}

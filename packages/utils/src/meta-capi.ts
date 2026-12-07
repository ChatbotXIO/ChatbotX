/**
 * Low-level wire-adjacent types and shared enums for Meta's Conversions API
 * (CAPI) — for both Business Messaging and Pixel/server events. Depends
 * only on zod, like `utils/variables.ts`. Lives here (not `packages/business`)
 * so `integrations/meta-conversions` — which deliberately does NOT depend on
 * `@chatbotx.io/business` — can still import these shapes, and so
 * `packages/database`'s `AdsConversionEvent.contents` / `MetaCapiEvent.*`
 * columns can use the same types their writers do.
 */
import { z } from "zod"

/**
 * Hash-only Meta Conversions API `user_data` customer-information fields.
 * Every present field is a SHA-256 lowercase-hex digest, wrapped in a
 * single-element array, per Meta's Customer Information Parameters spec
 * (https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters).
 * Never plaintext PII — values are produced by the contact→hash mapper in
 * `packages/business/src/meta-conversions/hash-user-data.ts`; this type only
 * pins the wire shape both that mapper and the channel payload builders
 * (`integrations/meta-conversions/src/apis/events.ts`,
 * `integrations/whatsapp/src/api/conversions.ts`) agree on.
 */
export type HashedCapiUserData = {
  em?: string[]
  ph?: string[]
  fn?: string[]
  ln?: string[]
  external_id?: string[]
}

/**
 * The channels with a CAPI integration. Lives here (not in `packages/database`)
 * so the builder and its UI read the list without importing the database
 * schema; `packages/database` re-exports it for the `MetaCapiEvent` column.
 */
export const metaCapiChannelValues = [
  "messenger",
  "instagram",
  "whatsapp",
] as const
export const metaCapiChannelSchema = z.enum(metaCapiChannelValues)
export type MetaCapiChannel = z.infer<typeof metaCapiChannelSchema>

/** How many distinct hashes one `user_data` field may carry. */
export const CAPI_USER_DATA_MAX_VALUES = 5

const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/)

const hashedValuesSchema = z
  .array(sha256HexSchema)
  .min(1)
  .max(CAPI_USER_DATA_MAX_VALUES)
  .refine((values) => new Set(values).size === values.length, {
    message: "Hashes must be distinct",
  })

/**
 * The hashed customer identifiers a member-supplied event may store: `em` and
 * `ph` only, each a list of lowercase SHA-256 hex digests. Rejects plaintext
 * (a plain email or phone is not 64 hex characters) and any other key.
 */
export const hashedCapiUserDataSchema = z.strictObject({
  em: hashedValuesSchema.optional(),
  ph: hashedValuesSchema.optional(),
})

/** What a manual signal asks the sender for; one parser per kind. */
export const metaCapiManualInputKinds = [
  "orderValue",
  "customerIdentifier",
] as const
export type MetaCapiManualInputKind = (typeof metaCapiManualInputKinds)[number]

/**
 * The events a member or agent may send by hand, in display order. Single source
 * for the signal grid and for the fields each signal requires.
 */
export const metaCapiManualSignals = [
  { eventName: "Purchase", input: "orderValue" },
  { eventName: "LeadSubmitted", input: "customerIdentifier" },
  { eventName: "OrderCreated", input: "orderValue" },
  { eventName: "OrderShipped", input: "orderValue" },
  { eventName: "OrderDelivered", input: "orderValue" },
  { eventName: "OrderCanceled", input: "orderValue" },
  { eventName: "OrderReturned", input: "orderValue" },
] as const satisfies readonly {
  eventName: (typeof metaCapiBusinessMessagingEventNames)[number]
  input: MetaCapiManualInputKind
}[]

export type MetaCapiManualSignal = (typeof metaCapiManualSignals)[number]

/**
 * One Purchase `custom_data.contents[]` line item. `itemPrice` mirrors
 * Meta's wire `item_price` in camelCase — converted to the wire key at the
 * payload-builder boundary, matching every other camelCase-in/snake_case-out
 * field in the CAPI payload builders.
 */
export type PurchaseContentItem = {
  id: string
  quantity: number
  itemPrice: number
}

/** Most line items one event carries (ChatbotX bound; Meta documents none). */
export const MAX_PURCHASE_CONTENT_ITEMS = 50
/** Longest line-item id. */
export const MAX_PURCHASE_CONTENT_ID_LENGTH = 200

/** The line items of an event, validated at the boundary that stores them. */
export const purchaseContentItemSchema = z.object({
  id: z.string().trim().min(1).max(MAX_PURCHASE_CONTENT_ID_LENGTH),
  quantity: z.number().int().positive(),
  itemPrice: z.number().nonnegative(),
})
export const purchaseContentItemsSchema = z
  .array(purchaseContentItemSchema)
  .min(1)
  .max(MAX_PURCHASE_CONTENT_ITEMS)

/**
 * Meta's 14 documented Business Messaging CAPI events
 * (https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging).
 * Offered only when `action_source` is `business_messaging` — that endpoint's
 * docs list these events and never mention custom event names, so this
 * catalog is closed (no custom names — see `metaCapiActionSourcePolicy`).
 */
export const metaCapiBusinessMessagingEventNames = [
  "Purchase",
  "LeadSubmitted",
  "InitiateCheckout",
  "AddToCart",
  "ViewContent",
  "OrderCreated",
  "OrderShipped",
  "OrderDelivered",
  "OrderCanceled",
  "OrderReturned",
  "CartAbandoned",
  "QualifiedLead",
  "RatingProvided",
  "ReviewProvided",
] as const

/**
 * Meta Pixel's 17 standard events
 * (https://developers.facebook.com/docs/meta-pixel/reference). Offered for
 * every `action_source` other than `business_messaging`, alongside custom
 * event names (see `metaCapiActionSourcePolicy`).
 */
export const metaPixelStandardEventNames = [
  "AddPaymentInfo",
  "AddToCart",
  "AddToWishlist",
  "CompleteRegistration",
  "Contact",
  "CustomizeProduct",
  "Donate",
  "FindLocation",
  "InitiateCheckout",
  "Lead",
  "Purchase",
  "Schedule",
  "Search",
  "StartTrial",
  "SubmitApplication",
  "Subscribe",
  "ViewContent",
] as const

/**
 * Base validation rule for every CAPI `event_name` — standard or custom —
 * per Meta's Pixel custom-events rule: "must be strings, and cannot exceed
 * 50 characters in length"
 * (https://developers.facebook.com/docs/meta-pixel/implementation/conversion-tracking).
 * No extra charset restriction is published, so none is enforced here.
 * Catalog membership (which names are valid for a given `action_source`) is
 * a separate refinement built on top of this base rule, not part of it.
 */
export const metaCapiEventNameSchema = z.string().trim().min(1).max(50)

/**
 * `eventName` is a plain string at the type level (DB column, integration
 * input, business input) — not a branded literal union — so every existing
 * caller supplying a bare string literal (e.g. `capiEventNameByEventType` in
 * the ads-conversion sender) keeps compiling. Catalog membership is enforced
 * at validation time via `metaCapiEventNameSchema` plus the per-action-source
 * catalog, not at the type level.
 */
export type MetaCapiEventName = string

/** One of the two documented event catalogs an `action_source` can offer. */
export type MetaCapiEventCatalog = "businessMessaging" | "pixel"

/** Default `eventName` to preselect for each event catalog. */
export const defaultEventNameByCatalog: Record<MetaCapiEventCatalog, string> = {
  businessMessaging: "LeadSubmitted",
  pixel: "Lead",
}

/** Standard event names, looked up by which catalog they belong to. */
export const eventNamesByCatalog: Record<
  MetaCapiEventCatalog,
  readonly string[]
> = {
  businessMessaging: metaCapiBusinessMessagingEventNames,
  pixel: metaPixelStandardEventNames,
}

/**
 * Meta's `action_source` values offered by ChatbotX
 * (https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/server-event#action_source).
 * `website` and `app` are excluded: `event_source_url` and
 * `client_user_agent` are each "required for website events", and `app_data`
 * is "Required for app events" — none of which ChatbotX's messaging-driven
 * flow/trigger steps can supply.
 */
export const metaCapiActionSourceValues = [
  "business_messaging",
  "email",
  "phone_call",
  "chat",
  "physical_store",
  "system_generated",
  "other",
] as const
export const metaCapiActionSourceSchema = z.enum(metaCapiActionSourceValues)
export type MetaCapiActionSource = z.infer<typeof metaCapiActionSourceSchema>

/**
 * The `action_source` a new step/action starts with, and what a stored step
 * saved before the field existed is read as.
 */
export const defaultMetaCapiActionSource: MetaCapiActionSource =
  "business_messaging"

const PLAIN_DECIMAL_PATTERN = /^\d+(\.\d+)?$/
const ISO_4217_PATTERN = /^[A-Z]{3}$/

/** Largest value or unit price an event carries; beyond it a number loses precision. */
export const META_CAPI_MAX_AMOUNT = Number.MAX_SAFE_INTEGER

/**
 * Meta CAPI `custom_data.value`: a canonical plain decimal, already trimmed,
 * with no locale normalisation ("12,50" is ambiguous between 12.50 and 1250)
 * and small enough to survive `Number()` exactly — a digit string long
 * enough to overflow to `Infinity` would otherwise serialise as `null`.
 */
export const metaCapiValueSchema = z
  .string()
  .trim()
  .regex(PLAIN_DECIMAL_PATTERN, "Value must be a plain number such as 19.99")
  .refine(
    (value) => Number(value) <= META_CAPI_MAX_AMOUNT,
    "Value is too large",
  )

/**
 * Longest `custom_data.order_id` accepted. Meta documents it only as "the order
 * ID for this transaction as a string" with no length limit, so this follows
 * the sibling free-text limit (`contentName`, 200) and fits any real order id.
 */
export const META_CAPI_ORDER_ID_MAX_LENGTH = 200

/** Meta CAPI `custom_data.order_id`: a trimmed, non-empty string. */
export const metaCapiOrderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(META_CAPI_ORDER_ID_MAX_LENGTH)

/** Meta CAPI `custom_data.currency`: a 3-letter ISO 4217 code, upper-cased. */
export const metaCapiCurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(
    z
      .string()
      .regex(
        ISO_4217_PATTERN,
        "Currency must be a 3-letter ISO 4217 code such as USD",
      ),
  )

/**
 * Meta CAPI `custom_data.content_type` values
 * (https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/custom-data).
 */
/**
 * The person's messaging id an admin pastes for a CAPI "Send test event": a
 * page-scoped user id, an IG-scoped user id, or a click-to-WhatsApp click id.
 * Meta's Test events tab hands out sample values in exactly this alphabet.
 * Shared by the dialog (client) and the business layer (server) so the two
 * can never disagree on what is accepted.
 */
export const CAPI_TEST_MESSAGING_ID_MAX_LENGTH = 512
export const capiTestMessagingIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(CAPI_TEST_MESSAGING_ID_MAX_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/)

/**
 * The Events Manager `test_event_code` (Test events tab). Meta issues codes like
 * `TEST12345`; any short token of this alphabet is accepted so a format change
 * on Meta's side does not lock users out. One schema for the stored Page-wide
 * code, the per-request code of a test send and an Auto send rule test.
 */
export const metaCapiTestEventCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)

/** How many data rows of an uploaded conversion file a sample test reads: it sends the first one that passes, or the one named by `rowNumber` (2 is the first data row). */
export const CONVERSION_IMPORT_SAMPLE_SCAN_ROWS = 20

/** The number of a conversion file's first data row: the header is row 1. */
export const CONVERSION_IMPORT_FIRST_DATA_ROW = 2

export const metaCapiContentTypeValues = ["product", "product_group"] as const
export const metaCapiContentTypeSchema = z.enum(metaCapiContentTypeValues)
export type MetaCapiContentType = z.infer<typeof metaCapiContentTypeSchema>

/**
 * How old an event may be (by its `event_time`) when Meta still accepts it:
 * 7 days, except 62 days for `physical_store` (offline events).
 */
const DEFAULT_MAX_EVENT_AGE_DAYS = 7
const PHYSICAL_STORE_MAX_EVENT_AGE_DAYS = 62

/**
 * Single shared policy object keyed by `action_source`, driving both the
 * builder UI's event-name catalog and the worker sender's identity
 * strategy — no second map, no inline `=== "business_messaging"` literal
 * outside this object. Only `business_messaging` uses the
 * messaging-channel identity (page-scoped id / phone number + `ctwa_clid`);
 * every other action source identifies the person via hashed customer
 * information only (`HashedCapiUserData`). `maxEventAgeDays` is the age
 * window readiness, retry, import validation, the expiry sweep and the working
 * table prune all read.
 */
export const metaCapiActionSourcePolicy = {
  business_messaging: {
    usesMessagingIdentity: true,
    eventCatalog: "businessMessaging",
    allowsCustomEventNames: false,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
  email: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
  phone_call: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
  chat: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
  physical_store: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: PHYSICAL_STORE_MAX_EVENT_AGE_DAYS,
  },
  system_generated: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
  other: {
    usesMessagingIdentity: false,
    eventCatalog: "pixel",
    allowsCustomEventNames: true,
    maxEventAgeDays: DEFAULT_MAX_EVENT_AGE_DAYS,
  },
} satisfies Record<
  MetaCapiActionSource,
  {
    usesMessagingIdentity: boolean
    eventCatalog: MetaCapiEventCatalog
    allowsCustomEventNames: boolean
    maxEventAgeDays: number
  }
>

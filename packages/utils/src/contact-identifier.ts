import { z } from "zod"
import { type ChannelType, channelTypes } from "./channel"
import {
  CONTACT_ID_OPERATOR_SHAPES,
  EXACT_MATCH_OPERATOR_SHAPES,
  exceedsExactMatchLimits,
  type FilterValueShape,
  MAX_EXACT_MATCH_LIST_VALUES,
  MAX_EXACT_MATCH_RAW_VALUES,
  type OperatorValueShapes,
  operatorsOfShapes,
  stringValues,
  valueContainsVariablePlaceholder,
  valueShapeOf,
} from "./contact-filter-value-format"
import type { OperatorType } from "./custom-field"
import { zodBigintIdAsString } from "./zod"

/**
 * The identifiers a contact can be filtered by: one filter field per
 * `ContactInbox` identity column a channel keys a contact on. Written as an
 * explicit literal tuple so the contact filter enum can spread it with its
 * literal types intact.
 */
export const contactIdentifierFilterFields = z.enum([
  "whatsappId",
  "whatsappBsuid",
  "messengerPsid",
  "instagramIgsid",
  "tiktokUserId",
  "telegramChatId",
  "zaloUserId",
  "zaloPersonalUserId",
  "lineUserId",
  "threadsUsername",
  "webchatGuestId",
  "apiExternalId",
])

export type ContactIdentifierFilterField = z.infer<
  typeof contactIdentifierFilterFields
>

/** How a channel spells its id when storing it (and so how a filter must spell it). */
export const contactIdentifierNormalizations = z.enum([
  "asSent",
  "digitsOnly",
  "lowercase",
])
type ContactIdentifierNormalization = z.infer<
  typeof contactIdentifierNormalizations
>

/** i18n keys (builder `en.json`) naming each identity in the platform's own term. */
export type ContactIdentityLabelKey =
  | "fields.channelIdentity.psid"
  | "fields.channelIdentity.igsid"
  | "fields.channelIdentity.whatsappId"
  | "fields.channelIdentity.bsuid"
  | "fields.channelIdentity.zaloUserId"
  | "fields.channelIdentity.lineUserId"
  | "fields.channelIdentity.telegramChatId"
  | "fields.channelIdentity.tiktokUserId"
  | "fields.channelIdentity.threadsUsername"
  | "fields.channelIdentity.webchatGuestId"
  | "fields.channelIdentity.externalId"
  | "fields.email.label"
  | "fields.phone.label"

type ContactIdentityKind = {
  labelKey: ContactIdentityLabelKey
  normalization: ContactIdentifierNormalization
  /** A sample id, shown in the filter-fields discovery. */
  example: string
  /** `null` when no filter field exposes it (smtp: the email filter covers it). */
  filterField: ContactIdentifierFilterField | null
  /** The WhatsApp ID is not the BSUID, so rows keyed by the BSUID never match it. */
  excludesSourceUserIdKeyedRows?: true
  /** The identifier is the contact's phone number, so it needs phone access. */
  revealsPhoneNumber?: true
  /** The identifier is the contact's email address, so it needs email access. */
  revealsEmail?: true
  /**
   * The sender chooses the id, so it may contain commas or semicolons: a pasted
   * list of them is split on line breaks only.
   */
  freeText?: true
}

type ChannelContactIdentities = {
  /** `null` when the channel never owns a `ContactInbox` (omnichannel). */
  sourceId: ContactIdentityKind | null
  sourceUserId?: ContactIdentityKind
}

type ContactIdentityColumn = "sourceId" | "sourceUserId"

const asSentIdentity = (
  labelKey: ContactIdentityLabelKey,
  filterField: ContactIdentifierFilterField | null,
  example: string,
): ContactIdentityKind => ({
  labelKey,
  normalization: "asSent",
  example,
  filterField,
})

const freeTextIdentity = (
  labelKey: ContactIdentityLabelKey,
  filterField: ContactIdentifierFilterField | null,
  example: string,
): ContactIdentityKind => ({
  ...asSentIdentity(labelKey, filterField, example),
  freeText: true,
})

/**
 * The identity held in each `ContactInbox` column, per channel. Exhaustive on
 * purpose: a new `ChannelType` fails to compile until it declares what its
 * contacts are keyed by.
 */
export const CHANNEL_CONTACT_IDENTITIES: Record<
  ChannelType,
  ChannelContactIdentities
> = {
  whatsapp: {
    // `wa_id` is the E.164 digits without the "+".
    sourceId: {
      labelKey: "fields.channelIdentity.whatsappId",
      normalization: "digitsOnly",
      example: "84912345678",
      filterField: "whatsappId",
      excludesSourceUserIdKeyedRows: true,
      revealsPhoneNumber: true,
    },
    sourceUserId: asSentIdentity(
      "fields.channelIdentity.bsuid",
      "whatsappBsuid",
      "US.13491208655302741918",
    ),
  },
  messenger: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.psid",
      "messengerPsid",
      "6012345678901234",
    ),
  },
  instagram: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.igsid",
      "instagramIgsid",
      "17841400000000000",
    ),
  },
  tiktok: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.tiktokUserId",
      "tiktokUserId",
      "7000000000000000000",
    ),
  },
  // The other person's TikTok uid. Not filterable yet (no filter field).
  tiktokPersonal: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.tiktokUserId",
      null,
      "7000000000000000000",
    ),
  },
  telegram: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.telegramChatId",
      "telegramChatId",
      "123456789",
    ),
  },
  zalo: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.zaloUserId",
      "zaloUserId",
      "3000000000000000000",
    ),
  },
  zaloPersonal: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.zaloUserId",
      "zaloPersonalUserId",
      "1234567890123456789",
    ),
  },
  line: {
    sourceId: asSentIdentity(
      "fields.channelIdentity.lineUserId",
      "lineUserId",
      "U1234567890abcdef1234567890abcdef",
    ),
  },
  threads: {
    // Threads contacts are keyed by the commenter's lower-cased username.
    sourceId: {
      labelKey: "fields.channelIdentity.threadsUsername",
      normalization: "lowercase",
      example: "ada_lovelace",
      filterField: "threadsUsername",
    },
  },
  // Webchat ids are minted when the contact is created; a sender can still
  // quote one back to find that contact.
  webchat: {
    sourceId: freeTextIdentity(
      "fields.channelIdentity.webchatGuestId",
      "webchatGuestId",
      "guest-7f3c2a",
    ),
  },
  api: {
    sourceId: freeTextIdentity(
      "fields.channelIdentity.externalId",
      "apiExternalId",
      "customer-1001",
    ),
  },
  smtp: {
    sourceId: {
      ...asSentIdentity("fields.email.label", null, "ada@example.com"),
      revealsEmail: true,
    },
  },
  // Keyed by the caller's E.164 number, as sent.
  voice: {
    sourceId: {
      ...asSentIdentity("fields.phone.label", null, "+14155550123"),
      revealsPhoneNumber: true,
    },
  },
  // Keyed by the texter's E.164 number, as sent.
  sms: {
    sourceId: asSentIdentity("fields.phone.label", null, "+14155550123"),
  },
  omnichannel: { sourceId: null },
}

/**
 * The channels whose `ContactInbox.sourceId` is the contact's phone number or
 * email address. Matching on that id would confirm who owns a number or an
 * address, so it needs the same email-and-phone access as reading them.
 */
export const CONTACT_INFO_IDENTITY_CHANNELS: ChannelType[] =
  channelTypes.options.filter((channel) => {
    const identity = CHANNEL_CONTACT_IDENTITIES[channel].sourceId
    return (
      identity?.revealsPhoneNumber === true || identity?.revealsEmail === true
    )
  })

/** The channels whose contact-inbox `sourceId` can be a phone number (the registry flag). */
export const PHONE_IDENTITY_CHANNELS: readonly ChannelType[] =
  channelTypes.options.filter(
    (channel) =>
      CHANNEL_CONTACT_IDENTITIES[channel].sourceId?.revealsPhoneNumber,
  )

// A `wa_id`: the international number without `+`, in E.164 length (7 to 15
// digits, no leading zero). A BSUID ("US.1349...") or a username never matches.
export const PHONE_IDENTITY_PATTERN = /^[1-9]\d{6,14}$/

type ScopedIdentity = {
  sourceId: string
  sourceUserId?: string | null
}

/**
 * Whether an identity's primary `sourceId` IS its channel-scoped user id (e.g. a
 * WhatsApp BSUID), so it must be addressed by the scoped id and is never a phone.
 */
export const isSourceUserIdKeyedIdentity = (
  identity: ScopedIdentity,
): boolean =>
  Boolean(identity.sourceUserId) && identity.sourceId === identity.sourceUserId

/**
 * The `+E.164` phone number a contact's primary channel identity already is, or
 * `undefined` when it is not one. Only a channel whose `sourceId` is declared a
 * phone (`revealsPhoneNumber`: a WhatsApp `wa_id`) qualifies, and only while the
 * id is a real number: a scoped-user-id keyed identity (a hidden-phone username
 * adopter) and anything that is not E.164-length digits are not. A `wa_id` is the
 * international number without its `+`, so `+<wa_id>` needs no country guess.
 * `+E.164` is the form every other phone writer stores and the one Meta
 * matching, offline conversion import and `findByPhone` compare; voice never
 * qualifies (its `sourceId` is `+E164` or `anonymous:<callId>`, and its adapter
 * sets the phone itself), so do not widen the pattern to accept a `+`.
 */
export const resolveIdentityPhoneNumber = (
  // A plain string: an `Inbox.channel` value as stored, which may be a legacy
  // channel the registry no longer lists (it simply does not qualify).
  channel: string,
  identity: ScopedIdentity,
): string | undefined =>
  PHONE_IDENTITY_CHANNELS.some((phoneChannel) => phoneChannel === channel) &&
  !isSourceUserIdKeyedIdentity(identity) &&
  PHONE_IDENTITY_PATTERN.test(identity.sourceId)
    ? `+${identity.sourceId}`
    : undefined

export const isContactIdentifierFilterField = (
  field: string,
): field is ContactIdentifierFilterField =>
  contactIdentifierFilterFields.safeParse(field).success

type ContactIdentifierFilter = {
  channel: ChannelType
  column: ContactIdentityColumn
  kind: ContactIdentityKind
}

/** The registry viewed by filter field; every enum value appears exactly once. */
export const CONTACT_IDENTIFIER_FILTERS: Record<
  ContactIdentifierFilterField,
  ContactIdentifierFilter
> = Object.fromEntries(
  channelTypes.options.flatMap((channel) =>
    (["sourceId", "sourceUserId"] as const).flatMap((column) => {
      const kind = CHANNEL_CONTACT_IDENTITIES[channel][column]
      return kind?.filterField
        ? [[kind.filterField, { channel, column, kind }]]
        : []
    }),
  ),
) as Record<ContactIdentifierFilterField, ContactIdentifierFilter>

/**
 * Longest id a filter accepts. Storage (`ContactInbox.sourceId`/`sourceUserId`
 * are unbounded `text`) and the inbound API contact id (`min(1)` only) set no
 * limit, so this is a sanity bound well above any real platform id; a longer
 * value matches no stored id and is rejected rather than bound as a parameter.
 */
export const MAX_CONTACT_IDENTIFIER_LENGTH = 1024

const NON_DIGITS_PATTERN = /\D/g

const NORMALIZERS: Record<
  ContactIdentifierNormalization,
  (raw: string) => string | null
> = {
  asSent: (raw) => raw,
  digitsOnly: (raw) => raw.replace(NON_DIGITS_PATTERN, "") || null,
  lowercase: (raw) => raw.toLowerCase(),
}

/** Storage rule: the id as a sender spells it, written into `ContactInbox`. No trim. */
export const normalizeContactIdentity = (
  normalization: ContactIdentifierNormalization,
  raw: string,
): string | null => NORMALIZERS[normalization](raw)

/** A phone-style spelling: digits with the `+`, spaces and punctuation people type. */
const PHONE_SPELLING_PATTERN = /^[+\d\s().-]+$/

/**
 * Filter input: trimmed, then the storage rule; `null` when nothing is left or
 * it is over `MAX_CONTACT_IDENTIFIER_LENGTH`. A `digitsOnly` id must also be
 * spelled like a phone number: storage strips letters, but a filter value with
 * letters (`84912345678abc`, a BSUID) is a mistake, not that phone.
 */
export const normalizeContactIdentifierInput = (
  field: ContactIdentifierFilterField,
  raw: string,
): string | null => {
  const { normalization } = CONTACT_IDENTIFIER_FILTERS[field].kind
  const trimmed = raw.trim()
  if (normalization === "digitsOnly" && !PHONE_SPELLING_PATTERN.test(trimmed)) {
    return null
  }
  const normalized = normalizeContactIdentity(normalization, trimmed) || null
  return normalized !== null &&
    normalized.length <= MAX_CONTACT_IDENTIFIER_LENGTH
    ? normalized
    : null
}

/**
 * What a filter field that matches an id exactly (`contactId` and every channel
 * id field) shares: the operators it takes, the value each takes, and how one
 * value is read. One lookup for the schema, the picker, discovery and the paste
 * box, so none of them re-derives it per field.
 */
type ExactMatchField = {
  operatorShapes: OperatorValueShapes
  /** Allowed operators, in display order (`eq` first). */
  operators: readonly OperatorType[]
  /** Set for a channel id field; absent for `contactId`. */
  identifier?: ContactIdentifierFilter
  /** Turns one typed value into the id it matches, or `null` when it is not valid. */
  normalize: (raw: string) => string | null
}

const bigintId = zodBigintIdAsString()
/** Filter input for `contactId`: trimmed, then a bigint id; `null` otherwise. */
export const normalizeContactId = (raw: string): string | null =>
  bigintId.safeParse(raw.trim()).success ? raw.trim() : null

const CONTACT_ID_OPERATORS = operatorsOfShapes(CONTACT_ID_OPERATOR_SHAPES)
const CONTACT_IDENTIFIER_OPERATORS = operatorsOfShapes(
  EXACT_MATCH_OPERATOR_SHAPES,
)

const EXACT_MATCH_FIELD_ENTRIES: [string, ExactMatchField][] = [
  [
    "contactId",
    {
      operatorShapes: CONTACT_ID_OPERATOR_SHAPES,
      operators: CONTACT_ID_OPERATORS,
      normalize: normalizeContactId,
    },
  ],
  ...contactIdentifierFilterFields.options.map(
    (field): [string, ExactMatchField] => [
      field,
      {
        operatorShapes: EXACT_MATCH_OPERATOR_SHAPES,
        operators: CONTACT_IDENTIFIER_OPERATORS,
        identifier: CONTACT_IDENTIFIER_FILTERS[field],
        normalize: (raw) => normalizeContactIdentifierInput(field, raw),
      },
    ],
  ),
]

/** `contactId` and the channel id fields, by field name. */
export const EXACT_MATCH_FIELDS: ReadonlyMap<string, ExactMatchField> = new Map(
  EXACT_MATCH_FIELD_ENTRIES,
)

export const getExactMatchField = (
  field: string,
): ExactMatchField | undefined => EXACT_MATCH_FIELDS.get(field)

const exactMatchShapeMessage = (
  shape: FilterValueShape | undefined,
  noun: string,
): string =>
  shape === "list"
    ? `Takes a list of one to ${MAX_EXACT_MATCH_LIST_VALUES} distinct ${noun}s (at most ${MAX_EXACT_MATCH_RAW_VALUES} entries, repeats included)`
    : `Takes one ${noun}`

/** Why a `contactId` or channel id condition's value is rejected. */
export type ExactMatchValueReason =
  /** A `{{variable}}` in a channel id outside a flow Condition step. */
  | "variablesNotAllowed"
  /** An id over `MAX_CONTACT_IDENTIFIER_LENGTH` once normalized. */
  | "tooLong"
  /** Anything else: empty, not this id's format, or past the list limits. */
  | "invalid"

type ExactMatchValueInput = {
  operator: string
  value: unknown
  allowPlaceholders: boolean
}

const isOverlongIdentifier = (exact: ExactMatchField, item: string): boolean =>
  exact.identifier !== undefined &&
  (normalizeContactIdentity(exact.identifier.kind.normalization, item.trim())
    ?.length ?? 0) > MAX_CONTACT_IDENTIFIER_LENGTH

/**
 * One typed value of an exact-match field, read as the id it matches; `null`
 * when it is not valid. A `{{variable}}` is read before normalization (digit
 * normalization would turn `{{phone_2}}` into the id "2"): kept as typed where
 * `allowPlaceholders` and the field is a channel id, invalid otherwise.
 */
export const normalizeExactMatchInput = (
  exact: ExactMatchField,
  raw: string,
  allowPlaceholders: boolean,
): string | null => {
  if (!valueContainsVariablePlaceholder(raw)) {
    return exact.normalize(raw)
  }
  return allowPlaceholders && exact.identifier ? raw.trim() : null
}

/**
 * Why the value of a `contactId` or channel id condition is rejected, or
 * `undefined` when it is fine. The 500 cap counts distinct ids after
 * normalization, so a repeat (or `+84 912` and `84912`) costs nothing. One rule
 * for the editor schema, the public flow publish schema and the editor's inline
 * message.
 *
 * `allowPlaceholders`: the flow Condition step resolves `{{variables}}` before
 * matching, so a placeholder is a value there; elsewhere it is plain text and
 * rejected where normalization fails.
 */
export const exactMatchValueReason = (
  exact: ExactMatchField,
  { operator, value, allowPlaceholders }: ExactMatchValueInput,
): ExactMatchValueReason | undefined => {
  const shape = valueShapeOf(exact.operatorShapes, operator)
  const values = shape && stringValues(shape, value)
  // Only a channel id field takes a `{{variable}}`, and only on the flow
  // Condition step; a contact id never does, so it is just not a numeric id.
  if (
    values &&
    exact.identifier !== undefined &&
    !allowPlaceholders &&
    values.some((item) => valueContainsVariablePlaceholder(item))
  ) {
    return "variablesNotAllowed"
  }
  const ids =
    values && !exceedsExactMatchLimits(values.length, 0)
      ? values.map((item) =>
          normalizeExactMatchInput(exact, item, allowPlaceholders),
        )
      : undefined
  const isValid =
    ids &&
    ids.length > 0 &&
    !ids.includes(null) &&
    !exceedsExactMatchLimits(ids.length, new Set(ids).size)
  if (isValid) {
    return
  }
  return values?.some(
    (item) =>
      !valueContainsVariablePlaceholder(item) &&
      isOverlongIdentifier(exact, item),
  )
    ? "tooLong"
    : "invalid"
}

const exactMatchRequirement = ({ identifier }: ExactMatchField): string => {
  if (!identifier) {
    return "each must be a numeric contact id"
  }
  return identifier.kind.normalization === "digitsOnly"
    ? "each must be spelled like a phone number (digits, +, spaces, ( ) . -)"
    : "each must be non-empty"
}

/** `exactMatchValueReason` spelled out for the editor schema and the flow publish schema. */
export const exactMatchValueIssue = (
  field: string,
  exact: ExactMatchField,
  input: ExactMatchValueInput,
): string | undefined => {
  const reason = exactMatchValueReason(exact, input)
  if (!reason) {
    return
  }
  const shape = valueShapeOf(exact.operatorShapes, input.operator)
  const noun = exact.identifier ? `${field} value` : "contact id"
  const takes = exactMatchShapeMessage(shape, noun)
  if (reason === "variablesNotAllowed") {
    return `${takes}; {{variables}} are only resolved in a flow Condition step, so they are not allowed here`
  }
  return `${takes}; ${exactMatchRequirement(exact)}`
}

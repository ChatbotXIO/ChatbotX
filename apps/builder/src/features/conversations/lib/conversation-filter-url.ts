import {
  type ChannelType,
  type ConversationBotCategory,
  type ConversationStatus,
  contactActivityAdProviders,
  contactActivityMatches,
  conversationBotCategories,
  conversationSourcePostLiveStates,
  type InboxDateField,
  impliedInboxKinds,
  inboxAiStates,
  inboxDateFields,
  inboxListKinds,
  inboxListOrders,
  inboxPostSourceModes,
  inboxPrivateReplyStatuses,
  inboxProviderAiStates,
  inboxReplyStates,
  inboxResolutions,
  inboxSourceRelations,
  inboxTagMatches,
  intelligenceOutcome,
  intelligencePriority,
  orderStatuses,
  reviewRecommendationFilters,
} from "@chatbotx.io/database/partials"
import {
  createLoader,
  createSerializer,
  type inferParserType,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsInteger,
  parseAsNativeArrayOf,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server"
import { z } from "zod"
import type { ContactFilterRequest } from "@/features/contact-filter/schema"
import {
  hasAdFilter,
  hasProviderAiChannelConflict,
  hasWebsiteFilter,
  type InboxFilterInput,
  inboxFilterShape,
  inboxFilterViolations,
  isPrivateReplyDm,
} from "../schema/query"

/**
 * The URL state of the inbox filters (toolbar, Tags, and the funnel's Assignee and Orders): one query
 * parameter per filter, absent when it is off. Defaults are never written
 * (`tagMatch=all` is simply not there), so a shared link stays short.
 * Arrays are comma separated; ids are digits, assignees are `u_<id>`,
 * `t_<id>` or `unassigned`, so nothing needs escaping. Page URLs and campaign
 * parameters can hold any character, so they repeat their key instead.
 *
 * What is read from a URL is untrusted (it can be edited by hand): parsing
 * goes through `normalizeInboxUrlFilters`, which only ever returns a
 * combination the list accepts.
 */
export const conversationFilterParsers = {
  intelligenceOutcomes: parseAsArrayOf(
    parseAsStringLiteral(intelligenceOutcome.options),
  ),
  intelligencePriorities: parseAsArrayOf(
    parseAsStringLiteral(intelligencePriority.options),
  ),
  needsAttention: parseAsBoolean,
  unread: parseAsBoolean,
  kind: parseAsStringLiteral(inboxListKinds.options),
  recommendation: parseAsStringLiteral(reviewRecommendationFilters.options),
  replyState: parseAsStringLiteral(inboxReplyStates.options),
  order: parseAsStringLiteral(inboxListOrders.options),
  resolution: parseAsStringLiteral(inboxResolutions.options),
  inboxIds: parseAsArrayOf(parseAsString),
  tagIds: parseAsArrayOf(parseAsString),
  tagMatch: parseAsStringLiteral(inboxTagMatches.options),
  excludeTagIds: parseAsArrayOf(parseAsString),
  untagged: parseAsBoolean,
  assignedIds: parseAsArrayOf(parseAsString),
  hasOrder: parseAsBoolean,
  orderStatuses: parseAsArrayOf(parseAsStringLiteral(orderStatuses.options)),
  excludeOrderStatuses: parseAsArrayOf(
    parseAsStringLiteral(orderStatuses.options),
  ),
  postIds: parseAsArrayOf(parseAsString),
  excludePostIds: parseAsArrayOf(parseAsString),
  postSourceMode: parseAsStringLiteral(inboxPostSourceModes.options),
  adIds: parseAsArrayOf(parseAsString),
  adProviders: parseAsArrayOf(
    parseAsStringLiteral(contactActivityAdProviders.options),
  ),
  adMatch: parseAsStringLiteral(contactActivityMatches.options),
  adRelation: parseAsStringLiteral(inboxSourceRelations.options),
  // Page URLs and `name=value` parameters, one repeated key per value
  // (`websiteUrls=a&websiteUrls=b`): the comma-separated array encoding
  // rewrites a `%2C` that a stored page keeps into a comma when it is read, so
  // such a page would come back as another one and match nothing.
  websiteUrls: parseAsNativeArrayOf(parseAsString),
  websiteParams: parseAsNativeArrayOf(parseAsString),
  websiteMatch: parseAsStringLiteral(contactActivityMatches.options),
  websiteRelation: parseAsStringLiteral(inboxSourceRelations.options),
  hasPhone: parseAsBoolean,
  hasEmail: parseAsBoolean,
  privateReplyStatus: parseAsStringLiteral(inboxPrivateReplyStatuses.options),
  orderMarked: parseAsBoolean,
  postLiveState: parseAsStringLiteral(conversationSourcePostLiveStates.options),
  aiState: parseAsStringLiteral(inboxAiStates.options),
  // The Messages menu: the channel provider's business AI (`all` is never written).
  providerAiState: parseAsStringLiteral(inboxProviderAiStates.options),
  // The header's Handled by menu (All / Bot / Human); `all` is never written.
  botCategory: parseAsStringLiteral(conversationBotCategories.options),
  dateField: parseAsStringLiteral(inboxDateFields.options),
  // ISO 8601 instants with a UTC offset (`from` inclusive, `to` exclusive).
  from: parseAsString,
  to: parseAsString,
  hourFrom: parseAsInteger,
  hourTo: parseAsInteger,
  timezone: parseAsString,
}

/** The parsed query parameters of the filters, `null` where a parameter is absent or unreadable. */
export type RawConversationFilterParams = inferParserType<
  typeof conversationFilterParsers
>

/**
 * Most characters the selected pages and parameters may add to the page URL.
 * Fifty pages of 400 bytes would reach about 30 KB, and a server refuses a
 * request line over about 16 KB (cookies included), so a link that long could
 * not be reloaded or shared.
 */
export const MAX_WEBSITE_URL_LENGTH = 6000

type WebsiteField = "websiteUrls" | "websiteParams"

const serializeWebsiteFilter = createSerializer({
  websiteUrls: conversationFilterParsers.websiteUrls,
  websiteParams: conversationFilterParsers.websiteParams,
})

/** What these pages and parameters add to the URL, counted as the serializer writes them. */
export const websiteLinkLength = (
  urls: readonly string[],
  params: readonly string[],
): number =>
  serializeWebsiteFilter({
    websiteUrls: [...urls],
    websiteParams: [...params],
  }).length

/**
 * The link length once one more value is added to a selection that already
 * takes `currentLength`: every value is its own `key=value` pair, so it adds
 * exactly what it takes alone (its `?` is the `&` that joins it).
 */
export const websiteLinkLengthWith = (
  currentLength: number,
  field: WebsiteField,
  value: string,
): number =>
  currentLength +
  serializeWebsiteFilter(
    field === "websiteUrls"
      ? { websiteUrls: [value] }
      : { websiteParams: [value] },
  ).length

/**
 * The longest start of the selection (pages first, then parameters) that fits
 * `MAX_WEBSITE_URL_LENGTH`; what does not fit is dropped from the end.
 */
export const fitWebsiteToLink = ({
  websiteParams,
  websiteUrls,
}: Pick<InboxUrlFilters, WebsiteField>): Pick<
  InboxUrlFilters,
  WebsiteField
> => {
  let used = 0
  let isFull = false
  const keep = (field: WebsiteField, values: string[] | undefined) => {
    const kept = values?.filter((value) => {
      const next = websiteLinkLengthWith(used, field, value)
      if (isFull || next > MAX_WEBSITE_URL_LENGTH) {
        isFull = true
        return false
      }
      used = next
      return true
    })
    return kept?.length ? kept : undefined
  }
  return {
    websiteUrls: keep("websiteUrls", websiteUrls),
    websiteParams: keep("websiteParams", websiteParams),
  }
}

/** The filters of the toolbar and the funnel's Assignee and Orders; every field is absent when off. */
export type InboxUrlFilters = {
  /** The toolbar's Unread toggle; sent as the `unread` status of `tags`. */
  unread?: true
  kind?: InboxFilterInput["kind"]
  /** The Reviews item's option: only the review threads whose review is such; absent is every review. */
  recommendation?: InboxFilterInput["recommendation"]
  replyState?: InboxFilterInput["replyState"]
  order?: InboxFilterInput["order"]
  /**
   * The Tasks item: `open` / `closed` = only the open / completed (archived)
   * conversations, both written to the URL. Absent is the item's default, All:
   * the request then sends `all` (`buildConversationFilters`), and `all` itself is
   * never written to the URL (a link that carries it opens as the plain list).
   */
  resolution?: InboxFilterInput["resolution"]
  /** The funnel's Inbox field: conversations whose contact talks through any of these inboxes. */
  inboxIds?: string[]
  tagIds?: string[]
  tagMatch?: InboxFilterInput["tagMatch"]
  excludeTagIds?: string[]
  untagged?: true
  assignedIds?: string[]
  hasOrder?: boolean
  orderStatuses?: InboxFilterInput["orderStatuses"]
  excludeOrderStatuses?: InboxFilterInput["excludeOrderStatuses"]
  postIds?: string[]
  excludePostIds?: string[]
  /**
   * `privateReplyDm` = the Source popover's "Messages from comments": `postIds`
   * then name posts whose private replies reached the customers listed. Absent
   * is `commentThread`, the default, which is never written to the URL.
   */
  postSourceMode?: InboxFilterInput["postSourceMode"]
  adIds?: string[]
  adProviders?: InboxFilterInput["adProviders"]
  /** Absent is `any`; written to the URL only as `all`. */
  adMatch?: InboxFilterInput["adMatch"]
  /** Absent is `touch`; written to the URL only as `origin`. */
  adRelation?: InboxFilterInput["adRelation"]
  /** Page URLs in the form the recorder stores them (see `canonicalWebPage`). */
  websiteUrls?: string[]
  /** `name=value` campaign parameters with the decoded value. */
  websiteParams?: string[]
  websiteMatch?: InboxFilterInput["websiteMatch"]
  websiteRelation?: InboxFilterInput["websiteRelation"]
  hasPhone?: boolean
  hasEmail?: boolean
  privateReplyStatus?: InboxFilterInput["privateReplyStatus"]
  orderMarked?: boolean
  postLiveState?: InboxFilterInput["postLiveState"]
  intelligenceOutcomes?: InboxFilterInput["intelligenceOutcomes"]
  intelligencePriorities?: InboxFilterInput["intelligencePriorities"]
  needsAttention?: boolean
  aiState?: InboxFilterInput["aiState"]
  providerAiState?: InboxFilterInput["providerAiState"]
  /**
   * The header's Handled by menu: `bot` / `human`. Absent is `all`, which is
   * never written. The list refuses it next to `aiState`, so the two are never
   * both set (the control used last wins, and a link that carries both keeps
   * the AI state).
   */
  botCategory?: Exclude<ConversationBotCategory, "all">
  dateField?: InboxFilterInput["dateField"]
  /** Start of the range, inclusive: an ISO 8601 date-time with a UTC offset. */
  from?: string
  /** End of the range, exclusive: an ISO 8601 date-time with a UTC offset. */
  to?: string
  hourFrom?: number
  hourTo?: number
  /** The IANA timezone `hourFrom` and `hourTo` are read in. */
  timezone?: string
}

/** The fields of the Date popover; they are set and cleared together. */
export type DateFilterFields = Pick<
  InboxUrlFilters,
  "dateField" | "from" | "to" | "hourFrom" | "hourTo" | "timezone"
>

/** What no date filter sets: spread it to switch the Date filter off. */
export const NO_DATE_FILTER = {
  dateField: undefined,
  from: undefined,
  to: undefined,
  hourFrom: undefined,
  hourTo: undefined,
  timezone: undefined,
} as const satisfies DateFilterFields

/**
 * The options of the Comments submenu, each the one marker filter it sets. The
 * submenu is a radio group, so one option is on at a time, and the toolbar only
 * offers one side of each marker (not "private reply sent", not "not marked"):
 * the URL is held to the same shape, so a link never carries a filter the
 * toolbar cannot show.
 */
export const COMMENT_OPTION_FILTERS = {
  notSent: { privateReplyStatus: "notSent" },
  orderMarked: { orderMarked: true },
  live: { postLiveState: "live" },
  notLive: { postLiveState: "notLive" },
} as const satisfies Record<
  string,
  Pick<InboxUrlFilters, "privateReplyStatus" | "orderMarked" | "postLiveState">
>

export type CommentOption = keyof typeof COMMENT_OPTION_FILTERS

/** What no Comments option sets: spread it to switch every option off. */
export const NO_COMMENT_OPTION = {
  privateReplyStatus: undefined,
  orderMarked: undefined,
  postLiveState: undefined,
} as const

/** The Comments option these filters hold, or `null`; the first one when a link carries several. */
export const commentOptionOf = (
  filters: Pick<
    InboxUrlFilters,
    "privateReplyStatus" | "orderMarked" | "postLiveState"
  >,
): CommentOption | null =>
  (Object.keys(COMMENT_OPTION_FILTERS) as CommentOption[]).find((option) =>
    Object.entries(COMMENT_OPTION_FILTERS[option]).every(
      ([field, value]) => filters[field as keyof typeof filters] === value,
    ),
  ) ?? null

/** The filters of the Advanced popover and the search box: they live in the form, not in the URL. */
export type AdvancedConversationFilters = {
  channel?: ChannelType
  status?: ConversationStatus[]
  keyword?: string
  tags?: ConversationStatus[]
  contactFilter?: ContactFilterRequest["contactFilter"]
}

/**
 * The filters that go to the list request: the URL's, but for the Unread
 * toggle (it arrives in `tags`) and the range, which is sent as dates.
 */
export type InboxRequestFilters = Omit<
  InboxUrlFilters,
  "unread" | "from" | "to"
> & { from?: Date; to?: Date }

/** Reads the filter parameters of a Next.js `searchParams` object (server pages). */
export const loadConversationFilterParams = createLoader(
  conversationFilterParsers,
)

const fieldsSchema = z.object(inboxFilterShape)

type ValueField = keyof typeof inboxFilterShape

/** The fields the list schema validates, one by one, so a bad value only drops itself. */
const SCHEMA_FIELDS = (Object.keys(inboxFilterShape) as ValueField[]).filter(
  (field): field is ValueField & keyof RawConversationFilterParams =>
    field in conversationFilterParsers,
)

const DATE_FIELDS = [
  "dateField",
  "from",
  "to",
  "hourFrom",
  "hourTo",
  "timezone",
] as const
const HOUR_FIELDS = ["hourFrom", "hourTo", "timezone"] as const

/**
 * What is dropped with the field a broken rule names. The date filter only
 * makes sense whole: a broken range drops the date, hours included, and a
 * broken hour window drops the hours and keeps the range. A Created range over
 * the span limit is broken only by its hour window (Created alone has no
 * limit), so only the hours go.
 */
const FIELDS_DROPPED_WITH: Partial<
  Record<keyof InboxFilterInput, readonly string[]>
> = {
  dateField: DATE_FIELDS,
  from: DATE_FIELDS,
  to: DATE_FIELDS,
  hourFrom: HOUR_FIELDS,
  hourTo: HOUR_FIELDS,
}

const fieldsDroppedWith = (
  rule: { path: keyof InboxFilterInput },
  current: InboxFilterInput,
): readonly string[] =>
  rule.path === "to" && current.dateField === "created"
    ? HOUR_FIELDS
    : (FIELDS_DROPPED_WITH[rule.path] ?? [rule.path])

/** The most rule-breaking passes before giving up; every pass removes at least one field. */
const MAX_NORMALIZE_PASSES = SCHEMA_FIELDS.length

/**
 * Turns whatever a URL carried into filters the list accepts, so a hand-edited
 * link can never produce a 422. Each value is read with the list's own schema
 * (bad values, duplicates and over-long arrays drop out), then the list's own
 * cross-field rules run, and a field named by a broken rule is dropped until
 * none is broken. One rule table decides both here and on the server.
 *
 * Two rules belong to the toolbar rather than the list: only one Comments
 * option stays (see `COMMENT_OPTION_FILTERS`), and the kind a comment option,
 * a post filter, a comment marker the link carried (even one the toolbar
 * cannot show) or an AI state implies is filled in, so the toolbar shows the
 * item the filter belongs to. `canFilterByContactInfo` is false for a member without the
 * `emailAndPhone` permission: the list ignores `hasPhone` and `hasEmail` for
 * them, so they are dropped here and a shared link opens as the plain list. `hasStore` is false
 * in a workspace without a store: the Orders section is hidden there, so the
 * order filters a link carries are dropped (they could not be cleared).
 */
export const normalizeInboxUrlFilters = (
  raw: Partial<RawConversationFilterParams>,
  {
    canFilterByContactInfo = true,
    hasStore = true,
  }: { canFilterByContactInfo?: boolean; hasStore?: boolean } = {},
): InboxUrlFilters => {
  const readable = Object.fromEntries(
    SCHEMA_FIELDS.flatMap((field) => {
      const value = raw[field]
      return value !== null &&
        value !== undefined &&
        inboxFilterShape[field].safeParse(value).success
        ? [[field, value]]
        : []
    }),
  )
  let current = fieldsSchema.parse(readable)
  for (let pass = 0; pass < MAX_NORMALIZE_PASSES; pass += 1) {
    const violations = inboxFilterViolations(current)
    if (violations.length === 0) {
      break
    }
    const dropped = new Set<string>(
      violations.flatMap((rule) => fieldsDroppedWith(rule, current)),
    )
    current = fieldsSchema.parse(
      Object.fromEntries(
        Object.entries(current).filter(
          ([field, value]) => !dropped.has(field) && value !== undefined,
        ),
      ),
    )
  }

  // A link can carry more pages than fit in one (see `MAX_WEBSITE_URL_LENGTH`).
  current = { ...current, ...fitWebsiteToLink(current) }

  // A comment marker the toolbar cannot show (`privateReplyStatus=sent`,
  // `orderMarked=false`) is not kept below, but the link was about comments:
  // the kind is the one the list's own rule says the filters imply.
  const commentOption = commentOptionOf(current)
  const impliedKind: InboxUrlFilters["kind"] = impliedInboxKinds(current)
    .values()
    .next().value

  return {
    unread: raw.unread === true ? true : undefined,
    kind: current.kind ?? impliedKind,
    // The toolbar offers Recommends and Doesn't recommend; a review whose recommendation was not received (`unknown`) is an API-only filter, so a link that carries it opens as all reviews.
    recommendation:
      current.recommendation === "unknown" ? undefined : current.recommendation,
    replyState: current.replyState,
    order: current.order,
    // `all` is the inbox's default (open and completed tasks): a link that spells it out opens as the plain list.
    resolution: current.resolution === "all" ? undefined : current.resolution,
    inboxIds: current.inboxIds,
    tagIds: current.tagIds,
    // `tagMatch` only means something next to `tagIds`; `all` is the default.
    tagMatch: current.tagIds && current.tagMatch === "any" ? "any" : undefined,
    excludeTagIds: current.excludeTagIds,
    // `false` only means "off" for this flag, unlike `hasOrder=false` ("No order").
    untagged: current.untagged === true ? true : undefined,
    assignedIds: current.assignedIds,
    hasOrder: hasStore ? current.hasOrder : undefined,
    orderStatuses: hasStore ? current.orderStatuses : undefined,
    excludeOrderStatuses: hasStore ? current.excludeOrderStatuses : undefined,
    postIds: current.postIds,
    excludePostIds: current.excludePostIds,
    // `commentThread` is the default: only the other mode is written.
    postSourceMode: isPrivateReplyDm(current) ? "privateReplyDm" : undefined,
    adIds: current.adIds,
    adProviders: current.adProviders,
    // The match and relation only mean something next to their values; `any` and `touch` are the defaults.
    adMatch:
      hasAdFilter(current) && current.adMatch === "all" ? "all" : undefined,
    adRelation:
      hasAdFilter(current) && current.adRelation === "origin"
        ? "origin"
        : undefined,
    websiteUrls: current.websiteUrls,
    websiteParams: current.websiteParams,
    websiteMatch:
      hasWebsiteFilter(current) && current.websiteMatch === "all"
        ? "all"
        : undefined,
    websiteRelation:
      hasWebsiteFilter(current) && current.websiteRelation === "origin"
        ? "origin"
        : undefined,
    hasPhone: canFilterByContactInfo ? current.hasPhone : undefined,
    hasEmail: canFilterByContactInfo ? current.hasEmail : undefined,
    ...NO_COMMENT_OPTION,
    ...(commentOption ? COMMENT_OPTION_FILTERS[commentOption] : {}),
    intelligenceOutcomes: current.intelligenceOutcomes,
    intelligencePriorities: current.intelligencePriorities,
    needsAttention: current.needsAttention,
    aiState: current.aiState,
    providerAiState: current.providerAiState,
    // `all` restricts nothing; the AI state wins over it (the list refuses both).
    botCategory:
      current.aiState || !raw.botCategory || raw.botCategory === "all"
        ? undefined
        : raw.botCategory,
    // The range keeps the spelling of the link (a UTC offset the viewer chose).
    dateField: current.dateField,
    from: current.from ? (raw.from ?? undefined) : undefined,
    to: current.to ? (raw.to ?? undefined) : undefined,
    hourFrom: current.hourFrom,
    hourTo: current.hourTo,
    timezone: current.timezone,
  }
}

const PARAMETER_FIELDS = Object.keys(
  conversationFilterParsers,
) as (keyof RawConversationFilterParams)[]

/** The query parameters for these filters: `null` clears a parameter. */
export const toConversationFilterParams = (
  filters: InboxUrlFilters,
): RawConversationFilterParams =>
  ({
    ...Object.fromEntries(
      PARAMETER_FIELDS.map((field) => [field, filters[field] ?? null]),
    ),
    // Repeated keys: an empty array clears them.
    websiteUrls: filters.websiteUrls ?? [],
    websiteParams: filters.websiteParams ?? [],
  }) as RawConversationFilterParams

/** The filters as the list request carries them: the Unread toggle becomes the `unread` status. */
export const toRequestFilters = (
  filters: InboxUrlFilters,
): InboxRequestFilters => {
  const { unread: _unread, from, to, botCategory, ...request } = filters
  return {
    ...request,
    // Never both: the list refuses `botCategory` next to `aiState`.
    ...(botCategory && !request.aiState ? { botCategory } : {}),
    ...(from ? { from: new Date(from) } : {}),
    ...(to ? { to: new Date(to) } : {}),
  }
}

/**
 * Everything the list request is built from: the Advanced filters, the toolbar
 * filters of the URL, and the toolbar's Unread toggle as the
 * `unread` status of `tags`. The one place that combines them, so the server
 * seed and the client build the same filters from the same URL.
 *
 * The Tasks item (`resolution`) is the control for archived conversations. The
 * inbox shows open and completed tasks alike unless it is set, so an unset item
 * asks for `all` (the API's own default stays `open`). The list refuses
 * `resolution=open|all` next to the legacy `archived` status, so that status
 * keeps the API default instead.
 *
 * A provider AI option that the chosen channel cannot answer (a channel without
 * routing, or "AI turned off" where the reason is not recorded) is dropped.
 */
export const buildConversationFilters = (
  advanced: AdvancedConversationFilters,
  url: InboxUrlFilters,
): AdvancedConversationFilters & InboxRequestFilters => {
  const statuses = advanced.tags ?? []
  const withUnread: ConversationStatus[] =
    url.unread && !statuses.includes("unread")
      ? [...statuses, "unread"]
      : statuses
  const request = toRequestFilters(url)
  const filters = {
    ...advanced,
    ...request,
    resolution:
      request.resolution ?? (statuses.includes("archived") ? undefined : "all"),
    tags: withUnread.length > 0 ? withUnread : undefined,
  }
  // The toolbar's provider AI option and the funnel's channel are chosen apart,
  // in either order: a pair the list refuses (same rule table as its 422) is
  // never sent, so the option's part is dropped.
  return hasProviderAiChannelConflict(filters)
    ? { ...filters, providerAiState: undefined }
    : filters
}

/** What the Advanced form and search box hold when nothing is chosen. */
const ADVANCED_DEFAULTS = {
  channel: "omnichannel",
} as const

/**
 * The Advanced values that actually narrow the list: a default (any bot
 * category, every channel, no keyword, no status, no condition) is dropped, so
 * an untouched form is the same request as no form at all.
 */
export const compactAdvancedFilters = (
  values: AdvancedConversationFilters,
): AdvancedConversationFilters => ({
  channel:
    values.channel === ADVANCED_DEFAULTS.channel ? undefined : values.channel,
  status: values.status?.length ? values.status : undefined,
  keyword: values.keyword?.trim() ? values.keyword : undefined,
  tags: values.tags?.length ? values.tags : undefined,
  contactFilter: values.contactFilter?.conditions.length
    ? values.contactFilter
    : undefined,
})

/**
 * The inverse of `buildConversationFilters` for the Advanced part: what the
 * funnel and the search box hold when the store already carries `filters`.
 * The URL-owned fields stay with the URL; the Unread toggle it added to `tags`
 * is taken back out, so building again gives the same request.
 */
export const advancedFiltersOf = (
  filters: AdvancedConversationFilters,
  url: InboxUrlFilters,
): AdvancedConversationFilters =>
  // Only the chosen fields: an `undefined` key would change the position of
  // that key in the request, and so its key string.
  Object.fromEntries(
    Object.entries(
      compactAdvancedFilters({
        channel: filters.channel,
        status: filters.status,
        keyword: filters.keyword,
        tags: url.unread
          ? filters.tags?.filter((tag) => tag !== "unread")
          : filters.tags,
        contactFilter: filters.contactFilter,
      }),
    ).filter(([, value]) => value !== undefined),
  )

/** Two filter sets are the same request when this is equal (undefined fields drop out of JSON). */
export const conversationFiltersKey = (
  filters: AdvancedConversationFilters & InboxRequestFilters,
): string => JSON.stringify(filters)

/** How many conditions each side of the Tags icon holds: the number on its tab. "No tags" counts as one included condition. */
export const tagSectionCounts = (
  filters: InboxUrlFilters,
): Record<"include" | "exclude", number> => ({
  include: (filters.tagIds?.length ?? 0) + (filters.untagged ? 1 : 0),
  exclude: filters.excludeTagIds?.length ?? 0,
})

/** How many conditions the Tags icon holds: its badge. The AND / OR condition adds nothing, and orders or assignee never count here. */
export const countTagConditions = (filters: InboxUrlFilters): number => {
  const counts = tagSectionCounts(filters)
  return counts.include + counts.exclude
}

/** How many order conditions are set: counted into the funnel's badge. */
export const countOrderConditions = (filters: InboxUrlFilters): number =>
  (filters.hasOrder === undefined ? 0 : 1) +
  (filters.orderStatuses?.length ?? 0) +
  (filters.excludeOrderStatuses?.length ?? 0)

/** How many inboxes are selected: counted into the funnel's badge. */
export const countInboxConditions = (filters: InboxUrlFilters): number =>
  filters.inboxIds?.length ?? 0

/** How many assignees are selected: counted into the funnel's badge. */
export const countAssigneeConditions = (filters: InboxUrlFilters): number =>
  filters.assignedIds?.length ?? 0

/**
 * How many conditions the funnel's form fields hold: a channel, the selected
 * statuses and the contact conditions. `advanced` is the form's
 * values as `compactAdvancedFilters` reads them (defaults dropped).
 */
export const countAdvancedConditions = (
  advanced: AdvancedConversationFilters,
): number =>
  (advanced.channel ? 1 : 0) +
  (advanced.tags?.length ?? 0) +
  (advanced.contactFilter?.conditions.length ?? 0)

/** Whether any URL filter is on. */
export const hasInboxUrlFilters = (filters: InboxUrlFilters): boolean =>
  Object.values(filters).some((value) => value !== undefined)

/** A realtime event family that can change whether a conversation belongs to a list. */
export type InboxFilterSignal = "message" | "assignment" | "tag" | "routing"

/** Every filter the list request can carry. */
type ConversationFilters = AdvancedConversationFilters & InboxRequestFilters

/**
 * How one filter's result follows the conversations: the events that can move
 * a conversation into or out of the list, `interval` when no event announces
 * it (orders change without telling the inbox, a post's threads are only known
 * to the server, an order mark and a bot pause or resume publish nothing, a
 * private reply is recorded on the comment's conversation while its message
 * event belongs to the DM, and the ads and web pages a customer came through
 * are recorded as activity that no event announces: these lists are refreshed
 * on an interval), or `static` when nothing moves a conversation without
 * reloading the list. A list of events may also name `interval`: a filter that
 * an event re-checks at once and the interval catches when nothing announced
 * it (the contact's phone and email).
 */
type FilterClass =
  | readonly (InboxFilterSignal | "interval")[]
  | "interval"
  | "static"

/**
 * What can move a conversation's date. The first customer message sets the
 * created date once; the updated dates follow messages, archive and
 * assignment changes and the contact's tags.
 */
const DATE_FIELD_SIGNALS: Record<InboxDateField, FilterClass> = {
  created: ["message"],
  updated: ["message", "assignment", "tag"],
}

/**
 * The one table that classifies every filter of the list request: a filter
 * added to the request does not compile until it is classified here. An entry
 * that is a function reads the filters, for a filter whose class depends on
 * its value.
 */
const FILTER_CLASSES: Record<
  keyof ConversationFilters,
  FilterClass | ((filters: ConversationFilters) => FilterClass)
> = {
  // Unread, SLA windows, "waiting for a reply" and the waiting order all
  // follow the messages and the read state.
  tags: ["message"],
  replyState: ["message"],
  order: ["message"],
  assignedIds: ["assignment"],
  tagIds: ["tag"],
  excludeTagIds: ["tag"],
  untagged: ["tag"],
  // A customer's message that carries a phone number or an email address is
  // saved to the contact while the worker handles it, so the message event
  // re-checks that conversation. A change made elsewhere (the contact panel,
  // an import, another thread of the same contact) has no event: the interval
  // refresh picks it up.
  hasPhone: ["message", "interval"],
  hasEmail: ["message", "interval"],
  // A comment's live state follows its messages.
  postLiveState: ["message"],
  dateField: ({ dateField }) =>
    dateField ? DATE_FIELD_SIGNALS[dateField] : "static",
  // A new customer message reopens a completed task, so it leaves "Closed"
  // (the message event arrives with the reopen already written). Open and All
  // need no signal: Open takes the reopened row in with the head refresh every
  // message for an unloaded conversation already schedules, All keeps every row.
  resolution: ({ resolution }) =>
    resolution === "closed" ? ["message"] : "static",
  hasOrder: "interval",
  orderMarked: "interval",
  privateReplyStatus: "interval",
  intelligenceOutcomes: ["message", "interval"],
  intelligencePriorities: ["message", "interval"],
  needsAttention: ["message", "interval"],
  aiState: "interval",
  // A routing change (a handover, a take-back) is announced; the expiry of a
  // routed thread is not, so the interval catches it.
  providerAiState: ["routing", "interval"],
  // A review edited on the platform (a recommendation turned negative) publishes no event.
  recommendation: "interval",
  // A bot pause or resume publishes no event, like the AI state.
  botCategory: "interval",
  orderStatuses: "interval",
  excludeOrderStatuses: "interval",
  postIds: "interval",
  excludePostIds: "interval",
  adIds: "interval",
  adProviders: "interval",
  websiteUrls: "interval",
  websiteParams: "interval",
  channel: "static",
  // Like the channel, which tests the same contact inboxes: a contact who
  // writes through a new inbox does so in a message to their direct chat, and
  // the head refresh of that message brings it in. Their other threads join
  // on the next load.
  inboxIds: "static",
  status: "static",
  keyword: "static",
  contactFilter: "static",
  kind: "static",
  tagMatch: "static",
  postSourceMode: "static",
  adMatch: "static",
  adRelation: "static",
  websiteMatch: "static",
  websiteRelation: "static",
  from: "static",
  to: "static",
  hourFrom: "static",
  hourTo: "static",
  timezone: "static",
}

/** The class of every filter the list carries (a filter that is off is left out). */
const classesOf = (filters: ConversationFilters): FilterClass[] =>
  (Object.keys(FILTER_CLASSES) as (keyof ConversationFilters)[]).flatMap(
    (field) => {
      const entry = FILTER_CLASSES[field]
      if (filters[field] === undefined) {
        return []
      }
      return [typeof entry === "function" ? entry(filters) : entry]
    },
  )

/**
 * Whether the list is narrowed by a filter. The sort order only arranges the
 * rows, and `resolution: "all"` (what `buildConversationFilters` asks for when
 * the Tasks item is unset) restricts nothing, so a list with just those is
 * still everything. The one rule
 * for "the open conversation may be missing from this list", used by the
 * server seed and the client load alike.
 */
export const isNarrowedByFilters = (filters: ConversationFilters): boolean => {
  const { order: _order, resolution, ...narrowing } = filters
  return (
    (resolution !== undefined && resolution !== "all") ||
    Object.values(narrowing).some((value) => value !== undefined)
  )
}

/** Whether a change of the filters' result has no realtime event to follow (see `FilterClass`). */
export const needsIntervalRefresh = (filters: InboxRequestFilters): boolean =>
  classesOf(filters).some((filterClass) =>
    typeof filterClass === "string"
      ? filterClass === "interval"
      : filterClass.includes("interval"),
  )

/** Whether one of the list's filters depends on this kind of event. */
export const filtersReactTo = (
  filters: ConversationFilters,
  signal: InboxFilterSignal,
): boolean =>
  classesOf(filters).some(
    (filterClass) =>
      typeof filterClass !== "string" && filterClass.includes(signal),
  )

/** Whether any filter can move a conversation into or out of the list, by an event or on the interval. */
export const hasMembershipFilters = (
  filters: AdvancedConversationFilters & InboxRequestFilters,
): boolean =>
  needsIntervalRefresh(filters) ||
  (["message", "assignment", "tag"] as const).some((signal) =>
    filtersReactTo(filters, signal),
  )

import {
  CONTACT_ACTIVITY_FILTERS,
  type ContactActivityAdProvider,
  type ContactActivityFilterField,
  type ContactActivityMatch,
  type ContactActivityTextReferenceType,
  type InboxPostSourceMode,
  type InboxSourceRelation,
  parseContactActivityReferences,
} from "@chatbotx.io/database/partials"
import type {
  InboxSourceClause,
  InboxSourceFilter,
} from "@chatbotx.io/database/repositories"
import type {
  ContactActivityTextReferenceRow,
  ContactActivityTextValue,
} from "@chatbotx.io/database/repositories/contact-activity"

/** The source fields of the inbox list, as the API takes them (values, not workspace ids). */
export type InboxSourceRequest = {
  postSourceMode?: InboxPostSourceMode
  /** `ChannelPost.id`s, as `channelPostManagement.list` returns them. */
  postIds?: string[]
  adIds?: string[]
  adProviders?: ContactActivityAdProvider[]
  adMatch?: ContactActivityMatch
  adRelation?: InboxSourceRelation
  /** Canonical page URLs. */
  websiteUrls?: string[]
  /** Canonical `name=value` campaign parameters. */
  websiteParams?: string[]
  websiteMatch?: ContactActivityMatch
  websiteRelation?: InboxSourceRelation
}

/**
 * The registry field each relation reads: `touch` the contact's own touches,
 * `origin` where the contact first came from.
 */
const RELATION_FIELDS = {
  touch: {
    ad: "clickedAd",
    adProvider: "clickedAdProvider",
    webPage: "visitedWebPage",
    webParam: "visitedWebParam",
  },
  origin: {
    ad: "originatedFromAd",
    adProvider: "originatedFromAdProvider",
    webPage: "originatedFromWebPage",
    webParam: "originatedFromWebParam",
  },
} as const satisfies Record<
  InboxSourceRelation,
  Record<string, ContactActivityFilterField>
>

const PRIVATE_REPLY_FIELD =
  "privateReplyReceived" as const satisfies ContactActivityFilterField

const dictionaryKey = (referenceType: string, value: string): string =>
  `${referenceType}:${value}`

/** The references of public values for a field; none when a value is unusable (the clause then matches nothing). */
const clauseOf = (
  field: ContactActivityFilterField,
  values: readonly string[],
): InboxSourceClause => ({
  field,
  references:
    parseContactActivityReferences(CONTACT_ACTIVITY_FILTERS[field], values) ??
    [],
})

const adFilter = ({
  adIds,
  adProviders,
  adMatch = "any",
  adRelation = "touch",
}: InboxSourceRequest): InboxSourceFilter[] => {
  const fields = RELATION_FIELDS[adRelation]
  if (adIds) {
    return [{ match: adMatch, clauses: [clauseOf(fields.ad, adIds)] }]
  }
  return adProviders
    ? [{ match: adMatch, clauses: [clauseOf(fields.adProvider, adProviders)] }]
    : []
}

/** The pages and parameters a request names, for one read of the text dictionary. */
export const websiteSourceValues = ({
  websiteUrls,
  websiteParams,
}: InboxSourceRequest): ContactActivityTextValue[] => [
  ...(websiteUrls ?? []).map((value) => ({
    referenceType: "webPage" as const,
    value,
  })),
  ...(websiteParams ?? []).map((value) => ({
    referenceType: "webParam" as const,
    value,
  })),
]

/**
 * Pages and parameters are one set of website values. A value the dictionary
 * does not hold was never recorded for anyone, so it matches nothing: with
 * `any` the other values still match, with `all` the whole filter matches
 * nothing.
 */
const websiteFilter = (
  {
    websiteUrls,
    websiteParams,
    websiteMatch = "any",
    websiteRelation = "touch",
  }: InboxSourceRequest,
  dictionary: readonly ContactActivityTextReferenceRow[],
): InboxSourceFilter[] => {
  const idByValue = new Map(
    dictionary.map(({ id, referenceType, value }) => [
      dictionaryKey(referenceType, value),
      id,
    ]),
  )
  const requested: {
    dimension: ContactActivityTextReferenceType
    values: string[]
  }[] = [
    ...(websiteUrls
      ? [{ dimension: "webPage" as const, values: websiteUrls }]
      : []),
    ...(websiteParams
      ? [{ dimension: "webParam" as const, values: websiteParams }]
      : []),
  ]
  if (requested.length === 0) {
    return []
  }

  const resolved = requested.map(({ dimension, values }) => ({
    field: RELATION_FIELDS[websiteRelation][dimension],
    ids: values.flatMap(
      (value) => idByValue.get(dictionaryKey(dimension, value)) ?? [],
    ),
    wanted: values.length,
  }))
  const hasUnknownValue = resolved.some(
    ({ ids, wanted }) => ids.length < wanted,
  )
  return [
    {
      match: websiteMatch,
      clauses: resolved.map(({ field, ids }) =>
        clauseOf(field, websiteMatch === "all" && hasUnknownValue ? [] : ids),
      ),
    },
  ]
}

/** Direct chats of contacts who received a private reply from any of the posts. */
const privateReplyFilter = ({
  postSourceMode,
  postIds,
}: InboxSourceRequest): InboxSourceFilter[] =>
  postSourceMode === "privateReplyDm" && postIds
    ? [{ match: "any", clauses: [clauseOf(PRIVATE_REPLY_FIELD, postIds)] }]
    : []

/**
 * The repository's source filters for a request. `dictionary` holds the rows
 * of the request's website values that exist in the workspace's text
 * dictionary; the filters carry dictionary ids, never text.
 */
export const buildSourceFilters = (
  request: InboxSourceRequest,
  dictionary: readonly ContactActivityTextReferenceRow[],
): InboxSourceFilter[] => [
  ...privateReplyFilter(request),
  ...adFilter(request),
  ...websiteFilter(request, dictionary),
]

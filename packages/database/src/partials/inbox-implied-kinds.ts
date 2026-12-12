import type { InboxListKind, InboxPostSourceMode } from "./conversation"

/**
 * The inbox filters that decide which kind of conversation a list can hold.
 * Each field is read for presence only (an array counts when it has a value),
 * so the request schema, the URL, the toolbar and the list query can all pass
 * the shape they already have.
 */
export interface InboxImpliedKindFilters {
  adIds?: readonly unknown[]
  adProviders?: readonly unknown[]
  aiState?: unknown
  excludePostIds?: readonly unknown[]
  orderMarked?: unknown
  postIds?: readonly unknown[]
  postLiveState?: unknown
  postSourceMode?: InboxPostSourceMode
  privateReplyStatus?: unknown
  providerAiState?: unknown
  recommendation?: unknown
  /** Source filters already resolved to one list (the list query's `sources`). */
  sources?: readonly unknown[]
  websiteParams?: readonly unknown[]
  websiteUrls?: readonly unknown[]
}

const isSet = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== undefined

/**
 * The one rule for "this filter only exists for a kind of conversation": the
 * kinds the filters limit the list to. Post filters of the comment threads and
 * the comment markers imply `comment`; `aiState`, `providerAiState` and the
 * source filters (ads, web pages, `postSourceMode=privateReplyDm`) imply
 * `direct`; `recommendation` implies `review`. `postIds` read as a source
 * filter under `privateReplyDm` (the direct chat) do not imply `comment`.
 * More than one kind in the result is a combination the list refuses.
 */
export const impliedInboxKinds = (
  filters: InboxImpliedKindFilters,
): Set<InboxListKind> => {
  const isPrivateReplyDm = filters.postSourceMode === "privateReplyDm"
  const kinds = new Set<InboxListKind>()
  if (isSet(filters.recommendation)) {
    kinds.add("review")
  }
  if (
    (isSet(filters.postIds) && !isPrivateReplyDm) ||
    isSet(filters.excludePostIds) ||
    filters.postSourceMode === "commentThread" ||
    isSet(filters.orderMarked) ||
    isSet(filters.privateReplyStatus) ||
    isSet(filters.postLiveState)
  ) {
    kinds.add("comment")
  }
  if (
    isSet(filters.aiState) ||
    isSet(filters.providerAiState) ||
    isPrivateReplyDm ||
    isSet(filters.adIds) ||
    isSet(filters.adProviders) ||
    isSet(filters.websiteUrls) ||
    isSet(filters.websiteParams) ||
    isSet(filters.sources)
  ) {
    kinds.add("direct")
  }
  return kinds
}

import { ORPCError } from "@orpc/client"

/** Statuses below 500 that still say "try again": a request timeout and a rate limit. */
const RETRYABLE_CLIENT_STATUSES: readonly number[] = [408, 429]

/**
 * Whether sending the same inbox request again can succeed: a network error, a
 * 5xx, a timeout or a rate limit can; a 4xx the server answered for this very
 * request (an id that no longer exists, a rule the filters break) cannot, and a
 * rate limit or timeout must never become a permanent failure.
 */
export const isRetryableInboxRequestError = (error: unknown): boolean =>
  !(error instanceof ORPCError) ||
  error.status >= 500 ||
  RETRYABLE_CLIENT_STATUSES.includes(error.status)

/** The translation key of the name the user knows each id filter by. */
const FILTER_LABEL_KEY = {
  tagIds: "inboxFilters.filterBy.tagsInclude",
  excludeTagIds: "inboxFilters.filterBy.tagsExclude",
  assignedIds: "inboxFilters.filterBy.assignee",
  inboxIds: "fields.inbox.label",
  postIds: "inboxFilters.source.title",
  excludePostIds: "inboxFilters.source.title",
} as const

export type InboxFilterLabelKey =
  (typeof FILTER_LABEL_KEY)[keyof typeof FILTER_LABEL_KEY]

/** Why the first page of the list did not load, as the list's empty state needs it. */
export type InboxListLoadFailure = {
  /** Whether "Retry" can help; when not, the only way forward is to clear the filters. */
  isRetryable: boolean
  /** The filter the server named (its messages start with the field), when it is one the user can see. */
  filterLabelKey: InboxFilterLabelKey | null
}

const isFilterField = (field: string): field is keyof typeof FILTER_LABEL_KEY =>
  Object.hasOwn(FILTER_LABEL_KEY, field)

/** The server's messages start with the field they are about: `tagIds: unknown tag ids ...`. */
const MESSAGE_FIELD = /^(\w+):/

export const describeInboxListLoadFailure = (
  error: unknown,
): InboxListLoadFailure => {
  const field =
    error instanceof ORPCError
      ? MESSAGE_FIELD.exec(error.message)?.[1]
      : undefined
  return {
    isRetryable: isRetryableInboxRequestError(error),
    filterLabelKey:
      field && isFilterField(field) ? FILTER_LABEL_KEY[field] : null,
  }
}

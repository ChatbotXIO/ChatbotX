import { z } from "zod"
import { EMAIL_THREAD_SOURCE_PREFIX } from "./email"

/**
 * Lives here (not `@chatbotx.io/database`) so a "use client" component (e.g.
 * the broadcast inbox picker) can read the enum without pulling in the
 * database package. `@chatbotx.io/database/partials` re-exports this for
 * existing backend importers. Mirrors the `channelTypes` precedent in
 * `./channel.ts`.
 */
export const inboxStatuses = z.enum(["connected", "disconnected"])
export type InboxStatus = z.infer<typeof inboxStatuses>

/** The longest contact identifier (`id:`, `phone:` or `email:` plus the value) a request may carry. */
export const CONTACT_IDENTIFIER_MAX_LENGTH = 320

/** Every conversation is exactly one of these; derive it with {@link conversationKindOfSource}, never from `sourceId` by hand. */
export const conversationKinds = z.enum(["direct", "comment", "review"])
export type ConversationKind = z.infer<typeof conversationKinds>

export const REVIEW_CONVERSATION_SOURCE_PREFIX = "review:"

/**
 * `REVIEW_CONVERSATION_SOURCE_PREFIX` as the SQL pattern literal of a `LIKE`.
 * The query predicates (`isReviewConversationSql`) and the partial index on
 * `Conversation` read it from here, so the index predicate and the query
 * predicate are the same expression and cannot drift.
 */
export const REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL = `'${REVIEW_CONVERSATION_SOURCE_PREFIX}%'`

/** `null` and `email:` threads are direct, `review:` is a review thread, everything else is a post comment thread. */
export const conversationKindOfSource = (
  sourceId: string | null | undefined,
): ConversationKind => {
  if (sourceId === null || sourceId === undefined) {
    return "direct"
  }
  if (sourceId.startsWith(EMAIL_THREAD_SOURCE_PREFIX)) {
    return "direct"
  }
  if (sourceId.startsWith(REVIEW_CONVERSATION_SOURCE_PREFIX)) {
    return "review"
  }
  return "comment"
}

export const reviewConversationSourceId = (reviewId: string): string =>
  `${REVIEW_CONVERSATION_SOURCE_PREFIX}${reviewId}`

const MAX_BIGINT = "9223372036854775807"
const REVIEW_SOURCE_ID_PATTERN = /^review:([1-9][0-9]{0,18})$/

/** The review id of a `review:<id>` source, or `null` for any other or out-of-range source. Mirrors `reviewIdOfConversationSourceSql`. */
export const reviewIdOfConversationSource = (
  sourceId: string | null | undefined,
): string | null => {
  const id = REVIEW_SOURCE_ID_PATTERN.exec(sourceId ?? "")?.[1]
  if (!id) {
    return null
  }
  const fitsBigint = id.length < 19 || id <= MAX_BIGINT
  return fitsBigint ? id : null
}

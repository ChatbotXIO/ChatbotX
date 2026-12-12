import { REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL } from "@chatbotx.io/utils/conversation"
import { type SQL, type SQLWrapper, sql } from "../client"

/** DMs and SMTP email threads are direct conversations; post threads are not. */
export const isDirectConversationSql = (sourceId: SQLWrapper): SQL =>
  sql`(${sourceId} IS NULL OR ${sourceId} LIKE 'email:%')`

/** Review threads (`review:<Review.id>` source). Total: NULL is never a review. */
export const isReviewConversationSql = (sourceId: SQLWrapper): SQL =>
  sql`(${sourceId} IS NOT NULL AND ${sourceId} LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)})`

/** Post comment threads: neither direct nor review. Total: NULL is never a comment. */
export const isCommentConversationSql = (sourceId: SQLWrapper): SQL =>
  sql`(${sourceId} IS NOT NULL AND ${sourceId} NOT LIKE 'email:%' AND ${sourceId} NOT LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)})`

/** Sort rank that puts the canonical DM (NULL source) first, then comment threads, then review threads. */
export const canonicalDmFirstRankSql = (sourceId: SQLWrapper): SQL =>
  sql`CASE WHEN ${sourceId} IS NULL THEN 0 WHEN ${isReviewConversationSql(sourceId)} THEN 2 ELSE 1 END`

/** The `Review.id` of a `review:<id>` source as a bigint; NULL for any other, malformed or out-of-range source (never throws). */
export const reviewIdOfConversationSourceSql = (sourceId: SQLWrapper): SQL =>
  sql`CASE WHEN ${sourceId} ~ '^review:[1-9][0-9]{0,18}$' AND (length(${sourceId}) < 26 OR substring(${sourceId} from 8) <= '9223372036854775807') THEN substring(${sourceId} from 8)::bigint END`

/**
 * The bot is effectively paused: switched off with no resume time, or with one
 * still in the future. A pause whose `botResumeAt` has passed is already over
 * (the next check resumes it), so the bot counts as on.
 */
export const isBotPausedSql = (
  botEnabled: SQLWrapper,
  botResumeAt: SQLWrapper,
): SQL =>
  sql`(${botEnabled} = false AND (${botResumeAt} IS NULL OR ${botResumeAt} > NOW()))`

import { REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL } from "@chatbotx.io/utils/conversation"
import { type SQL, type SQLWrapper, sql } from "../client"
import {
  BOT_HANDOVER_PAUSE_REASONS,
  type InboxAiState,
} from "../partials/conversation"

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

/** Paused until a set time: the pause has a resume time still to come. */
export const isBotPausedScheduledSql = (
  botEnabled: SQLWrapper,
  botResumeAt: SQLWrapper,
): SQL => sql`(${botEnabled} = false AND ${botResumeAt} > NOW())`

/** Paused until someone turns the bot back on: no resume time. */
export const isBotPausedForeverSql = (
  botEnabled: SQLWrapper,
  botResumeAt: SQLWrapper,
): SQL => sql`(${botEnabled} = false AND ${botResumeAt} IS NULL)`

/** The bot columns of a conversation that `botStateSql` reads. */
export type BotStateColumns = {
  botEnabled: SQLWrapper
  botResumeAt: SQLWrapper
  botPauseReason: SQLWrapper
}

/**
 * What the bot is doing in a conversation, one rule for the inbox `aiState`
 * filter and the contact filter `botState`. `handling` = the bot is on or its
 * pause has lapsed; `paused` = `isBotPausedSql` alone (every reason);
 * `turnedOff` = paused by a member, after a member's reply, or with no recorded
 * reason (paused before reasons were recorded); `handedOver` = paused by an
 * automatic transfer to a human (`BOT_HANDOVER_PAUSE_REASONS`).
 */
export const botStateSql = (
  state: InboxAiState,
  { botEnabled, botResumeAt, botPauseReason }: BotStateColumns,
): SQL => {
  const paused = isBotPausedSql(botEnabled, botResumeAt)
  const handoverReasons = [...BOT_HANDOVER_PAUSE_REASONS]
  switch (state) {
    case "handling":
      return sql`NOT ${paused}`
    case "paused":
      return paused
    case "turnedOff":
      return sql`(${paused} AND (${botPauseReason} IS NULL OR ${botPauseReason} NOT IN ${handoverReasons}))`
    case "handedOver":
      return sql`(${paused} AND ${botPauseReason} IN ${handoverReasons})`
    default:
      return state satisfies never
  }
}

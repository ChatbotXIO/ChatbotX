import { type SQL, sql } from "drizzle-orm"
import {
  contactBotPauseKindFilterValues,
  contactBotResumesAtOperators,
  contactBotStateFilterValues,
  operatorTypes,
  reviewRecommendationFilters,
} from "../../partials"
import { conversationModel, reviewModel } from "../../schema"
import {
  botStateSql,
  isBotPausedForeverSql,
  isBotPausedScheduledSql,
  isDirectConversationSql,
  isReviewConversationSql,
  reviewIdOfConversationSourceSql,
} from "../conversation"
import { buildPresenceSetWhere, enumFilterValues, existsWhere } from "./exists"
import {
  buildDatetimeAggregateComparison,
  resolveTimestamptzComparison,
} from "./predicates"
import type { ContactWhere, RawTable } from "./types"

/**
 * The contact's conversations bounded to the workspace: of one kind, or of
 * every kind when `kind` is omitted.
 */
const contactConversations =
  (kind?: (sourceId: typeof conversationModel.sourceId) => SQL) =>
  (table: RawTable, predicate?: SQL): SQL =>
    sql`SELECT 1 FROM ${conversationModel}
      WHERE ${conversationModel.contactId} = ${table.id}
        AND ${conversationModel.workspaceId} = ${table.workspaceId}${kind ? sql` AND ${kind(conversationModel.sourceId)}` : sql``}${predicate ? sql` AND ${predicate}` : sql``}`

/** The contact's review threads joined to their review, bounded to the workspace. */
const contactReviews = (table: RawTable, predicate?: SQL): SQL =>
  sql`SELECT 1 FROM ${conversationModel}
    INNER JOIN ${reviewModel}
      ON ${reviewModel.id} = ${reviewIdOfConversationSourceSql(conversationModel.sourceId)}
      AND ${reviewModel.workspaceId} = ${conversationModel.workspaceId}
    WHERE ${conversationModel.contactId} = ${table.id}
      AND ${conversationModel.workspaceId} = ${table.workspaceId}
      AND ${isReviewConversationSql(conversationModel.sourceId)}${predicate ? sql` AND ${predicate}` : sql``}`

/**
 * The recommendation of a review the contact left on a Page (`unknown` = the
 * provider never said). `isEmpty` = the contact left no review.
 */
export function buildReviewRecommendationWhere(
  operator: string,
  value: unknown,
): ContactWhere {
  const values = enumFilterValues(reviewRecommendationFilters, value)
  return buildPresenceSetWhere({
    operator,
    values,
    rows: contactReviews,
    matching: (chosen) => {
      const stored = chosen.filter((item) => item !== "unknown")
      const branches = [
        ...(stored.length > 0
          ? [
              sql`${reviewModel.recommendation}::text IN (${sql.join(
                stored.map((item) => sql`${item}`),
                sql`, `,
              )})`,
            ]
          : []),
        ...(chosen.includes("unknown")
          ? [sql`${reviewModel.recommendation} IS NULL`]
          : []),
      ]
      return sql`(${sql.join(branches, sql` OR `)})`
    },
  })
}

/**
 * What the bot is doing in one of the contact's direct conversations, by the
 * inbox `aiState` rule (`botStateSql`). `notIn` also finds contacts without a
 * direct conversation.
 */
export function buildBotStateWhere(
  operator: string,
  value: unknown,
): ContactWhere {
  if (operator === operatorTypes.enum.isEmpty) {
    return {}
  }
  const values = enumFilterValues(contactBotStateFilterValues, value)
  return buildPresenceSetWhere({
    operator,
    values,
    rows: contactConversations(isDirectConversationSql),
    matching: (chosen) =>
      sql`(${sql.join(
        chosen.map((state) => botStateSql(state, conversationModel)),
        sql` OR `,
      )})`,
  })
}

/**
 * The kind of pause on one of the contact's conversations: `scheduled`
 * (resumes at a set time) or `forever`. `in` = paused of a chosen kind,
 * `notIn` = not paused of any chosen kind (the bot running, or the contact has
 * no conversation, included). Same scope as the field's `eq` (every
 * conversation of the contact), so `in` with both kinds is `eq true`.
 */
export function buildBotPauseKindWhere(
  operator: string,
  value: unknown,
): ContactWhere {
  return buildPresenceSetWhere({
    operator,
    values: enumFilterValues(contactBotPauseKindFilterValues, value),
    rows: contactConversations(),
    matching: (chosen) =>
      sql`(${sql.join(
        chosen.map((kind) =>
          kind === "forever"
            ? isBotPausedForeverSql(
                conversationModel.botEnabled,
                conversationModel.botResumeAt,
              )
            : isBotPausedScheduledSql(
                conversationModel.botEnabled,
                conversationModel.botResumeAt,
              ),
        ),
        sql` OR `,
      )})`,
  })
}

const BOT_RESUMES_AT_OPERATORS: ReadonlySet<string> = new Set(
  contactBotResumesAtOperators,
)

/**
 * When the bot resumes in one of the contact's conversations. Only a
 * pause that still has a resume time to come matches, so a date in the past
 * finds nothing and a pause without an end never matches.
 */
export function buildBotResumesAtWhere(
  operator: string,
  value: unknown,
  timezone: string,
): ContactWhere {
  const render = BOT_RESUMES_AT_OPERATORS.has(operator)
    ? resolveTimestamptzComparison(operator, value, timezone)
    : undefined
  if (!render) {
    return {}
  }
  return existsWhere((_contactId, table) =>
    contactConversations()(
      table,
      sql`${isBotPausedScheduledSql(conversationModel.botEnabled, conversationModel.botResumeAt)} AND ${render(conversationModel.botResumeAt)}`,
    ),
  )
}

/**
 * The day of the contact's first message: the earliest
 * `firstCustomerMessageAt` of its conversations. Empty when the contact never
 * wrote (a conversation the business started has none).
 */
export function buildFirstMessageAtWhere(
  operator: string,
  value: unknown,
  timezone: string,
): ContactWhere {
  if (!buildDatetimeAggregateComparison(operator, value, sql`NULL`, timezone)) {
    return {}
  }
  return {
    RAW: (table: RawTable) =>
      buildDatetimeAggregateComparison(
        operator,
        value,
        sql`(SELECT MIN(${conversationModel.firstCustomerMessageAt}) FROM ${conversationModel}
          WHERE ${conversationModel.contactId} = ${table.id}
            AND ${conversationModel.workspaceId} = ${table.workspaceId})`,
        timezone,
      ) ?? sql`FALSE`,
  }
}

import { type SQL, sql } from "drizzle-orm"
import {
  contactBotStateFilterValues,
  operatorTypes,
  reviewRecommendationFilters,
} from "../../partials"
import { conversationModel, reviewModel } from "../../schema"
import {
  botStateSql,
  isDirectConversationSql,
  isReviewConversationSql,
  reviewIdOfConversationSourceSql,
} from "../conversation"
import { buildPresenceSetWhere, enumFilterValues } from "./exists"
import { buildDatetimeAggregateComparison } from "./predicates"
import type { ContactWhere, RawTable } from "./types"

const contactConversations =
  (kind: (sourceId: typeof conversationModel.sourceId) => SQL) =>
  (table: RawTable, predicate?: SQL): SQL =>
    sql`SELECT 1 FROM ${conversationModel}
      WHERE ${conversationModel.contactId} = ${table.id}
        AND ${conversationModel.workspaceId} = ${table.workspaceId}
        AND ${kind(conversationModel.sourceId)}${predicate ? sql` AND ${predicate}` : sql``}`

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

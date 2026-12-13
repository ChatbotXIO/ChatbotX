import { and, getTableColumns, gte, type SQL, sql } from "drizzle-orm"
import { logger } from "../../../logger"
import type {
  LastMessageLookup,
  MessageWithAttachments,
} from "../../../repositories/message/message-repository"
import type { MessageModel } from "../../../types"
import { isConnectionError } from "../../shared/errors"
import type { MessageShardDatabaseClient } from "../client"
import { messageModel } from "../shard-schema"
import { bucketByAge } from "./age-buckets"

/**
 * `Message` rows of a time-bounded lookup are chosen per conversation, so the
 * lookups whose `sinceTime` is the beginning of time (a conversation with no
 * activity anchor) are read apart: one of them must not drag the global lower
 * bound of every other lookup down to 1970 and give up chunk exclusion.
 */
const isFullHistoryLookup = (lookup: LastMessageLookup): boolean =>
  lookup.sinceTime.getTime() <= 0

/**
 * The newest message of each listed conversation in one statement: the
 * conversations (and their own `sinceTime`) are two parallel array parameters
 * unnested into a driving set, and each one probes
 * `Message_conversation_history_idx` for its single newest row (the same
 * `ORDER BY createdAt DESC, id DESC LIMIT 1` as `findLastByConversation`).
 * `lowerBound`, a constant no later than every `sinceTime`, lets the planner
 * leave out the chunks older than the whole batch; `null` reads all history.
 * A conversation without a message has no row.
 *
 * The caller passes the lookups of ONE age bucket (`bucketByAge`) with its own
 * `lowerBound`: the planner plans every chunk since the bound, so one stale
 * anchor in a shared statement made the recent lookups pay for hundreds of
 * chunks (prod: 252 ms of planning for 20 anchors from 2021 next to 500 recent
 * ones, 0.7 ms without them). Built apart from running it so a
 * test can EXPLAIN exactly this SQL.
 */
export const lastMessagesByConversationsSql = (props: {
  lookups: LastMessageLookup[]
  lowerBound: Date | null
  workspaceId: string
}): SQL => sql`
  SELECT m.*
  FROM unnest(
    ${sql.param(props.lookups.map((lookup) => lookup.conversationId))}::bigint[],
    ${sql.param(props.lookups.map((lookup) => lookup.sinceTime.toISOString()))}::timestamptz[]
  ) AS q("conversationId", "sinceTime")
  CROSS JOIN LATERAL (
    SELECT ${messageModel}.*
    FROM ${messageModel}
    WHERE ${and(
      sql`${messageModel.workspaceId} = ${props.workspaceId}::bigint`,
      sql`${messageModel.conversationId} = q."conversationId"`,
      sql`${messageModel.createdAt} >= q."sinceTime"`,
      props.lowerBound
        ? gte(messageModel.createdAt, props.lowerBound)
        : undefined,
    )}
    ORDER BY ${messageModel.createdAt} DESC, ${messageModel.id} DESC
    LIMIT 1
  ) AS m
`

const messageColumns = Object.entries(getTableColumns(messageModel))

/**
 * A raw `Message` row decoded as the query builder decodes it (each column's
 * own `mapFromDriverValue`), so a batched read returns the exact row shape of
 * `findLastByConversation`.
 */
export const decodeMessageRow = (
  row: Record<string, unknown>,
): MessageModel => {
  const decoded: Record<string, unknown> = {}
  for (const [key, column] of messageColumns) {
    const raw = row[column.name]
    decoded[key] =
      raw === null || raw === undefined ? null : column.mapFromDriverValue(raw)
  }
  return decoded as unknown as MessageModel
}

/**
 * One database's share of `findLastByConversations`: the newest message of
 * every lookup (one statement for the full-history lookups and one per age
 * bucket of the bounded ones, each with its own lower bound for chunk
 * exclusion) and the attachment counts of all of them in one more
 * (`attachCounts`). A failed group only loses its own conversations: the other
 * groups' rows are kept (logged).
 */
export const readLastMessagesFromShard = async (
  shardClient: MessageShardDatabaseClient,
  props: {
    attachCounts: (
      messages: MessageModel[],
    ) => Promise<MessageWithAttachments[]>
    lookups: LastMessageLookup[]
    workspaceId: string
  },
): Promise<MessageWithAttachments[]> => {
  const { attachCounts, lookups, workspaceId } = props
  const fullHistory = lookups.filter(isFullHistoryLookup)
  const bounded = lookups.filter((lookup) => !isFullHistoryLookup(lookup))
  // The bounded lookups are read per age bucket: a stale anchor must not lower
  // the bound (and so the planning cost) of the recent ones.
  const groups: { lookups: LastMessageLookup[]; lowerBound: Date | null }[] = [
    { lookups: fullHistory, lowerBound: null },
    ...bucketByAge(bounded, (lookup) => lookup.sinceTime).map((bucket) => ({
      lookups: bucket.items,
      lowerBound: bucket.lowerBound,
    })),
  ].filter((group) => group.lookups.length > 0)

  const settled = await Promise.allSettled(
    groups.map((group) =>
      shardClient.execute<Record<string, unknown>>(
        lastMessagesByConversationsSql({
          lookups: group.lookups,
          lowerBound: group.lowerBound,
          workspaceId,
        }),
      ),
    ),
  )
  // A lost connection must reach `withShardClientForRead`, which marks the
  // replica unhealthy and retries on the primary; only other failures are kept
  // partial.
  const lostConnection = settled.find(
    (outcome): outcome is PromiseRejectedResult =>
      outcome.status === "rejected" && isConnectionError(outcome.reason),
  )
  if (lostConnection) {
    throw lostConnection.reason
  }
  const messages = settled.flatMap((outcome, index) => {
    if (outcome.status === "fulfilled") {
      return outcome.value.rows.map(decodeMessageRow)
    }
    logger.warn(
      {
        err: outcome.reason,
        fullHistory: groups[index]?.lowerBound === null,
        conversationCount: groups[index]?.lookups.length,
      },
      "Last-message group failed in findLastByConversations",
    )
    return []
  })
  return messages.length === 0 ? [] : await attachCounts(messages)
}

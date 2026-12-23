import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm"
import {
  compareEligibleDirectMessages,
  type EligibleDirectMessage,
  type ExactTimeBound,
  type ListEligibleDirectMessagesParams,
} from "../../../repositories/message/message-repository"
import type { MessageShardDatabaseClient } from "../client"
import { messageModel } from "../shard-schema"
import { createdAtExactSql } from "./timeline-reader/window-queries"

const boundSql = (bound: ExactTimeBound) =>
  sql`(${bound.at}::timestamptz + ${bound.plusMicros ?? 0}::float8 * interval '1 microsecond')`

/** A date at or before the bound, to plan which databases to read (millisecond precision is enough). */
export const exactBoundFloor = (bound: ExactTimeBound): Date =>
  new Date(
    Date.parse(bound.at) + Math.floor((bound.plusMicros ?? 0) / 1000) - 1,
  )

/** The oldest `limit` eligible messages of one conversation. Served by `Message_conversation_history_idx`. */
const queryConversation = async (
  client: MessageShardDatabaseClient,
  params: ListEligibleDirectMessagesParams,
  conversationId: string,
): Promise<EligibleDirectMessage[]> => {
  const keysetAfter = params.after
    ? or(
        sql`${messageModel.createdAt} > ${params.after.createdAt}::timestamptz`,
        and(
          sql`${messageModel.createdAt} = ${params.after.createdAt}::timestamptz`,
          sql`${messageModel.id} > ${params.after.id}::bigint`,
        ),
      )
    : undefined
  const rows = await client
    .select({
      id: messageModel.id,
      createdAt: messageModel.createdAt,
      createdAtText: createdAtExactSql,
      messageType: messageModel.messageType,
    })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, params.workspaceId),
        eq(messageModel.contactInboxId, params.contactInboxId),
        eq(messageModel.conversationId, conversationId),
        gt(messageModel.createdAt, boundSql(params.createdAfter)),
        sql`${messageModel.createdAt} <= ${boundSql(params.createdThrough)}`,
        keysetAfter,
        eq(messageModel.type, "message"),
        isNull(messageModel.deletedAt),
        params.incomingOnly
          ? eq(messageModel.messageType, "incoming")
          : or(
              eq(messageModel.messageType, "incoming"),
              and(
                eq(messageModel.messageType, "outgoing"),
                isNull(messageModel.sendError),
              ),
            ),
      ),
    )
    .orderBy(asc(messageModel.createdAt), asc(messageModel.id))
    .limit(params.limit)

  return rows.flatMap((row) =>
    row.messageType === "incoming" || row.messageType === "outgoing"
      ? [{ ...row, messageType: row.messageType }]
      : [],
  )
}

/**
 * One database's page of the messages that count for a conversation start:
 * real messages (not comments or activities), not deleted, incoming, or
 * outgoing without a send error. One ordered read per conversation (a single
 * `IN` list with one global order and limit cannot use the history index across
 * threads), merged by `(createdAt, id)`.
 */
export const queryEligibleDirectMessages = async (
  client: MessageShardDatabaseClient,
  params: ListEligibleDirectMessagesParams,
): Promise<EligibleDirectMessage[]> => {
  const merged: EligibleDirectMessage[] = []
  for (const conversationId of params.conversationIds) {
    merged.push(...(await queryConversation(client, params, conversationId)))
  }
  return merged.sort(compareEligibleDirectMessages).slice(0, params.limit)
}

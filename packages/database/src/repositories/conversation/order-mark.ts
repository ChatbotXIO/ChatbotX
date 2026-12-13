import {
  and,
  type DatabaseClient,
  db,
  eq,
  isNotNull,
  isNull,
  sql,
} from "../../client"
import { isCommentConversationSql } from "../../queries/conversation"
import { conversationModel } from "../../schema"

/**
 * Guarded transition of `Conversation.orderMarkedAt` on a comment conversation:
 * marking sets it to now only while it is NULL, unmarking clears it only while
 * it is set. The workspace and comment predicates are part of the same
 * statement, so a wrong workspace or a direct conversation never matches.
 * Returns whether the row changed; `false` means already in the requested
 * state (a retry or a double click) or not a comment conversation of the
 * workspace.
 */
export async function setOrderMark(
  params: { workspaceId: string; conversationId: string; marked: boolean },
  tx: DatabaseClient = db,
): Promise<boolean> {
  const { workspaceId, conversationId, marked } = params
  const rows = await tx
    .update(conversationModel)
    .set({ orderMarkedAt: marked ? sql`NOW()` : null })
    .where(
      and(
        eq(conversationModel.workspaceId, workspaceId),
        eq(conversationModel.id, conversationId),
        isCommentConversationSql(conversationModel.sourceId),
        marked
          ? isNull(conversationModel.orderMarkedAt)
          : isNotNull(conversationModel.orderMarkedAt),
      ),
    )
    .returning({ id: conversationModel.id })
  return rows.length > 0
}

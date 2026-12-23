import { type DatabaseClient, db, eq, sql } from "../../client"
import { isDirectConversationSql } from "../../queries/conversation"
import { conversationModel } from "../../schema"

/**
 * The ids of a contact's direct conversations: the direct-message conversation
 * plus any email threads (an SMTP inbox has one `email:*` thread per
 * correspondence). Post comment and review threads are not direct.
 */
export const listDirectConversationIdsByContact = async (
  input: { workspaceId: string; contactId: string },
  tx: DatabaseClient = db,
): Promise<string[]> => {
  const rows = await tx
    .select({ id: conversationModel.id })
    .from(conversationModel)
    .where(
      sql`${eq(conversationModel.workspaceId, input.workspaceId)}
        AND ${eq(conversationModel.contactId, input.contactId)}
        AND ${isDirectConversationSql(conversationModel.sourceId)}`,
    )
  return rows.map((row) => row.id)
}

import { and, type DatabaseClient, db, eq, isNull } from "../../client"
import { isCommentConversationSql } from "../../queries/conversation"
import { conversationModel } from "../../schema"

type PrivateReplyScope = { workspaceId: string; conversationId: string }

const privateReplyScope = ({
  workspaceId,
  conversationId,
}: PrivateReplyScope) =>
  and(
    eq(conversationModel.workspaceId, workspaceId),
    eq(conversationModel.id, conversationId),
    isCommentConversationSql(conversationModel.sourceId),
  )

/**
 * Compare-and-set of `Conversation.privateReplyAt`, taken BEFORE the provider
 * call: the marker is written only while it is NULL, on a comment conversation
 * of the workspace, in one statement. Returns `true` when this attempt now owns
 * the marker (and may undo it with {@link clearPrivateReplyAttempt}); `false`
 * when the row was already marked, is not a comment conversation, or is not in
 * the workspace: the send still proceeds, it just does not own the marker.
 *
 * A write error propagates so the caller aborts the send.
 *
 * Residual accepted risk (plan 4.1): with two concurrent first private replies
 * on one conversation, the non-owner's accepted send can stay unmarked if its
 * best-effort re-assert (the same {@link tryMarkPrivateReply} run again) fails, or if it runs
 * before the owner's later compare-and-clear and so changes nothing.
 */
export async function tryMarkPrivateReply(
  params: PrivateReplyScope & { attemptAt: Date },
  tx: DatabaseClient = db,
): Promise<boolean> {
  const rows = await tx
    .update(conversationModel)
    .set({ privateReplyAt: params.attemptAt })
    .where(
      and(privateReplyScope(params), isNull(conversationModel.privateReplyAt)),
    )
    .returning({ id: conversationModel.id })
  return rows.length > 0
}

/**
 * Undoes the marker of ONE attempt: clears it only while it still holds that
 * attempt's own timestamp, so a marker set by another attempt (or re-asserted
 * since) is never removed. Run only when a typed dispatch outcome proves the
 * provider accepted nothing. Returns whether the row changed.
 */
export async function clearPrivateReplyAttempt(
  params: PrivateReplyScope & { attemptAt: Date },
  tx: DatabaseClient = db,
): Promise<boolean> {
  const rows = await tx
    .update(conversationModel)
    .set({ privateReplyAt: null })
    .where(
      and(
        privateReplyScope(params),
        eq(conversationModel.privateReplyAt, params.attemptAt),
      ),
    )
    .returning({ id: conversationModel.id })
  return rows.length > 0
}

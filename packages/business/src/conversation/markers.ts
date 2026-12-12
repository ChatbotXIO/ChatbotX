import {
  clearPrivateReplyAttempt as clearPrivateReplyAttemptRow,
  setOrderMark,
  tryMarkPrivateReply as tryMarkPrivateReplyRow,
} from "@chatbotx.io/database/repositories"
import type { ConversationModel } from "@chatbotx.io/database/types"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { notFoundException, orderMarkNotSupportedException } from "../errors"
import { logger } from "../logger"

type MarkerDeps = {
  invalidate(props: { workspaceId: string; ids: string[] }): Promise<void>
  findByUncached(props: {
    where: { id: string; workspaceId: string }
  }): Promise<Pick<ConversationModel, "orderMarkedAt"> | undefined>
}

type MarkerScope = { workspaceId: string; conversationId: string }

/**
 * The order mark as the API and the Inbox use it: refuses a direct, email or
 * review conversation (`orderMarkNotSupported`; comment threads only), applies
 * the guarded transition (`setOrderMark`, idempotent: a retry or a double
 * click changes nothing) and answers with the state the conversation holds
 * afterwards, so marking an already marked conversation (or unmarking an
 * unmarked one) succeeds unchanged.
 */
export async function applyOrderMark(
  conversations: MarkerDeps,
  props: {
    workspaceId: string
    conversation: Pick<ConversationModel, "id" | "sourceId">
    marked: boolean
  },
): Promise<{ orderMarkedAt: Date | null }> {
  const { workspaceId, conversation, marked } = props
  if (conversationKindOfSource(conversation.sourceId) !== "comment") {
    throw orderMarkNotSupportedException()
  }
  const changed = await setOrderMark({
    workspaceId,
    conversationId: conversation.id,
    marked,
  })
  if (changed) {
    await conversations.invalidate({ workspaceId, ids: [conversation.id] })
  }
  // Uncached: a reader that loaded the row before the UPDATE may have put
  // the old row back into the cache after the invalidation.
  const current = await conversations.findByUncached({
    where: { id: conversation.id, workspaceId },
  })
  if (!current) {
    throw notFoundException("Conversation not found")
  }
  return { orderMarkedAt: current.orderMarkedAt }
}

/**
 * The marker row is already written when this runs, and the plan aborts a
 * send only when the write itself fails: a cache error here must neither
 * abort the send nor leave the marker behind a thrown error.
 */
async function invalidateMarkerBestEffort(
  conversations: MarkerDeps,
  props: MarkerScope,
): Promise<void> {
  try {
    await conversations.invalidate({
      workspaceId: props.workspaceId,
      ids: [props.conversationId],
    })
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: props.workspaceId,
        conversationId: props.conversationId,
      },
      "Failed to invalidate the conversation cache after a private reply marker write",
    )
  }
}

/**
 * Takes the private-reply marker of a comment conversation before the
 * provider call (compare-and-set, see the repository `tryMarkPrivateReply`). `true` means
 * this attempt owns the marker. A failed write throws: the caller must abort
 * the send.
 */
export async function tryMarkPrivateReply(
  conversations: MarkerDeps,
  props: MarkerScope & { attemptAt: Date },
): Promise<boolean> {
  const owned = await tryMarkPrivateReplyRow(props)
  if (owned) {
    await invalidateMarkerBestEffort(conversations, props)
  }
  return owned
}

/**
 * Undoes the marker of one attempt after a dispatch proved the provider
 * accepted nothing. Touches the row only while it still holds that attempt's
 * timestamp.
 */
export async function clearPrivateReplyAttempt(
  conversations: MarkerDeps,
  props: MarkerScope & { attemptAt: Date },
): Promise<void> {
  if (await clearPrivateReplyAttemptRow(props)) {
    await invalidateMarkerBestEffort(conversations, props)
  }
}

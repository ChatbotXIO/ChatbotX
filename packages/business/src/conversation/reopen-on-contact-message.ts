import type { ConversationModel } from "@chatbotx.io/database/types"
import { logger } from "../logger"
import type { TriggerContext } from "./trigger-context"

type ReopenDeps = {
  unarchiveByIds(props: {
    workspaceId: string
    ids: string[]
    reopenIfArchivedAtOrBefore: Date
    triggerContext: TriggerContext
  }): Promise<void>
}

/**
 * A new message from the contact brings an archived conversation back to the
 * open list, however it was archived (a member, a flow, a trigger, an AI
 * action). The channel-agnostic rule behind every inbound path: callers pass
 * it for a message they have just stored for the first time (a redelivery
 * must not undo an archive made since) and whose author is the contact.
 *
 * - `conversation.archivedAt` is the archive the message's activity write
 *   OBSERVED: the value `recordInboundActivity` read back in the same UPDATE
 *   that stored the activity, so call it after that write. A conversation
 *   that is not archived costs no query and no write.
 * - The reopen is a compare-and-set in SQL (`updateArchived`: still archived
 *   AND `archivedAt` at or before the observed value). Any archive made
 *   after the observation, including re-archiving an archived row, writes a
 *   later `archivedAt` and wins, so a stale value cannot clear it. Concurrent
 *   messages reopen once and stamp `inboxStateChangedAt` once.
 * - The message's own timestamp is not compared with the archive, because
 *   for a DM, a live comment or a webchat message it is the host clock at
 *   the time the row was built, which may be before an archive that the
 *   activity write already observed. Only a message dated by the platform
 *   (`messageDatedByPlatform`, a replayed comment) must be after the
 *   observed archive: an old comment replayed later is not a new customer
 *   message and does not reopen.
 * - Call it before the message is announced (realtime, `message:received`):
 *   a list that re-checks on the event then already sees the conversation
 *   open, and a flow or trigger started by this very message that archives it
 *   again is not undone afterwards.
 * - A failure is logged and never thrown: the message is stored, a retry
 *   would no longer see it as new, and throwing would drop its automation.
 *   The next message from the contact reopens the conversation.
 */
export async function reopenOnContactMessage(
  conversations: ReopenDeps,
  props: {
    workspaceId: string
    conversation: Pick<ConversationModel, "id" | "archivedAt">
    messageCreatedAt: Date
    messageDatedByPlatform: boolean
    triggerContext: TriggerContext
  },
): Promise<void> {
  const {
    workspaceId,
    conversation,
    messageCreatedAt,
    messageDatedByPlatform,
    triggerContext,
  } = props
  const observedArchivedAt = conversation.archivedAt
  if (
    !observedArchivedAt ||
    (messageDatedByPlatform && messageCreatedAt <= observedArchivedAt)
  ) {
    return
  }
  try {
    await conversations.unarchiveByIds({
      workspaceId,
      ids: [conversation.id],
      reopenIfArchivedAtOrBefore: observedArchivedAt,
      triggerContext,
    })
  } catch (err) {
    logger.warn(
      { err, workspaceId, conversationId: conversation.id },
      "Reopening an archived conversation after a new contact message failed",
    )
  }
}

import {
  type ButtonTap,
  recordMessageWebhookEvent,
  recordMessageWebhookEventBestEffort,
} from "@chatbotx.io/business"
import type { MessageWithAttachments } from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
  InboxModel,
} from "@chatbotx.io/database/types"
import type { IncomingMessage } from "@chatbotx.io/sdk"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"

const noop = async (): Promise<void> => undefined

type SavedInboundMessage = {
  contactInbox: Pick<ContactInboxModel, "channel" | "contactId">
  conversation: Pick<ConversationModel, "id" | "sourceId">
  inbox: Pick<InboxModel, "channel" | "id" | "workspaceId">
  incomingMessage: Pick<IncomingMessage, "messageType" | "type">
  /** The stored message: new, or the existing one on a redelivery. */
  message: MessageWithAttachments
  isNew: boolean
  /** The job is being run again after a failed or crashed attempt. */
  isJobRetry: boolean
  /** A new echo of a send made outside ChatbotX, confidently not our own. */
  isExternalEcho: boolean
  tap?: ButtonTap
}

/**
 * The webhook event of a message `receiveMessage` just stored, to run as the
 * LAST step of the job (like `recordConversionOccurrences`): a failure then
 * retries only this idempotent recording and never skips the `isNew`-gated
 * work a retry can no longer reach. A no-op when the message is not announced:
 * only direct, non-comment conversations (D6).
 *
 * - `message_received`: an incoming message, when new or on a job retry (the
 *   recording is deduped by event id, so a retry of a stored message adds
 *   nothing). A failure throws so the inbound job retries.
 * - `message_sent` with sender `external`: a new echo of a send made outside
 *   ChatbotX. Best effort: the retry cannot tell the echo from our own send.
 */
export const buildInboundWebhookEvent = (
  saved: SavedInboundMessage,
): (() => Promise<void>) => {
  const { conversation, incomingMessage, message } = saved
  if (
    conversationKindOfSource(conversation.sourceId) !== "direct" ||
    incomingMessage.type === "comment"
  ) {
    return noop
  }
  const base = {
    workspaceId: saved.inbox.workspaceId,
    conversationId: conversation.id,
    contactId: saved.contactInbox.contactId,
    inboxId: saved.inbox.id,
    channelType: saved.inbox.channel,
    message,
    occurredAt: message.createdAt,
  }
  if (incomingMessage.messageType === "incoming") {
    if (!(saved.isNew || saved.isJobRetry)) {
      return noop
    }
    return () =>
      recordMessageWebhookEvent({
        ...base,
        event: "received",
        tap: saved.tap,
      })
  }
  if (incomingMessage.messageType === "outgoing" && saved.isExternalEcho) {
    return () =>
      recordMessageWebhookEventBestEffort({
        ...base,
        event: "sent",
        sender: { type: "external", userId: null },
      })
  }
  return noop
}

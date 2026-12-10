import { conversationService, messageService } from "@chatbotx.io/business"
import type { ContactVariableContext } from "../schema"

export const getQueuedMessages = async (
  context: ContactVariableContext,
): Promise<string | null> => {
  const { contact, contactInbox } = context
  if (!contactInbox) {
    return null
  }

  // The contact's conversation ids bound the read by each conversation's floor
  // (one indexed query); rows still match by contact inbox, so comment threads
  // stay included. With a last outgoing time the scan is already bounded and
  // the ids are ignored, so the query is skipped.
  const conversationIds = contactInbox.lastOutboundMessageAt
    ? []
    : await conversationService.listIdsByContactId({
        contactId: contact.id,
        workspaceId: contact.workspaceId,
      })

  // The contact's incoming texts since the last outgoing message; with none
  // sent yet, every incoming text counts (no guessed first-interaction bound).
  const messages = await messageService.listIncomingTextsByContactInbox({
    contactInboxId: contactInbox.id,
    conversationIds,
    limit: 50,
    sinceTime: contactInbox.lastOutboundMessageAt ?? undefined,
    workspaceId: contact.workspaceId,
  })

  if (messages.length === 0) {
    return null
  }

  return [...messages].reverse().join("\n")
}

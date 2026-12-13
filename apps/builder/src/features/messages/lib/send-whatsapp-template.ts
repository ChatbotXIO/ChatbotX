import {
  contactInboxService,
  conversationService,
  reviewService,
} from "@chatbotx.io/business"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { SendFrom } from "@chatbotx.io/utils/send-from"
import { ChatJobAction, chatQueue } from "@chatbotx.io/worker-config"
import type { SendWhatsappTemplateRequest } from "../schema/send-template"

/**
 * Sends one approved WhatsApp template into a conversation of the workspace
 * with runtime params. Resolves the conversation and the WhatsApp contact inbox
 * (scoped to the workspace), then enqueues the single-conversation template
 * job, which reuses the broadcast delivery engine and bypasses the 24h/standby
 * gate. The worker checks the template is approved and belongs to the inbox's
 * number, so a template of another number fails there, not here.
 */
export async function sendWhatsappTemplateToConversation(props: {
  workspaceId: string
  conversationId: string
  request: SendWhatsappTemplateRequest
  /** Who is sending: a signed-in member (`user`) or a workspace token (`api`). */
  sender: { initiatedBy: "api" } | { initiatedBy: "user"; adminId: string }
  /**
   * `inbox` for a member in the builder's Inbox (a failed template is kept
   * with its error), `api` for the Public API/CLI/MCP (a failed one is removed
   * and logged to the Error Log).
   */
  sendFrom: SendFrom
}): Promise<void> {
  const { workspaceId, conversationId, request, sender, sendFrom } = props
  const conversation = await conversationService.findByOrFail({
    where: { id: conversationId, workspaceId },
  })

  // A review thread takes public replies only; a template would be a DM.
  reviewService.assertDirectMessageAllowed(conversation)

  // Without an explicit `inboxId`, the most recent WhatsApp inbox of the
  // contact (not the most recent inbox of any channel).
  const contactInbox = request.inboxId
    ? await conversationService.resolveContactInboxForConversation({
        conversation,
        workspaceId,
        inboxId: request.inboxId,
      })
    : await findRecentWhatsappContactInbox(workspaceId, conversation.contactId)

  // The worker silently drops a send on any other channel, so refuse it here
  // rather than answer 202 for a message that will never go out.
  if (contactInbox.channel !== "whatsapp") {
    throw new ChatbotXException("This conversation has no WhatsApp inbox")
  }

  await chatQueue.add(ChatJobAction.sendWhatsappTemplateToConversation, {
    type: ChatJobAction.sendWhatsappTemplateToConversation,
    data: {
      conversation,
      contactInbox,
      templateId: request.templateId,
      templateData: request.templateData,
      ...sender,
      sendFrom,
    },
  })
}

async function findRecentWhatsappContactInbox(
  workspaceId: string,
  contactId: string,
) {
  const contactInboxes = await contactInboxService.listByContactId({
    workspaceId,
    contactId,
  })
  const recent = contactInboxes
    .filter((contactInbox) => contactInbox.channel === "whatsapp")
    .sort(
      (a, b) =>
        new Date(b.lastMessageAt ?? 0).getTime() -
        new Date(a.lastMessageAt ?? 0).getTime(),
    )[0]
  if (!recent) {
    throw notFoundException("Inbox not found")
  }
  return recent
}

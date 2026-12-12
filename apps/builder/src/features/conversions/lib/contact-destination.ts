import { conversationService } from "@chatbotx.io/business"
import { metaDestinationKey } from "@chatbotx.io/business/conversions/destination-key"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  contactIdFor,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"
import { NOT_FOUND_CODE, notFoundReason } from "./send-refusal"

/**
 * A 404 that also says which thing is missing. The reason lives on its own property,
 * never on `data`: `data` is rendered into the public message (`toDisplayMessage`), and
 * this 404's message must stay the plain one `metaCapiEvents.create` always returned.
 */
export class NotFoundWithReason extends ChatbotXException {
  readonly reason: (typeof notFoundReason)[keyof typeof notFoundReason]

  constructor(
    reason: (typeof notFoundReason)[keyof typeof notFoundReason],
    message: string,
  ) {
    super(message, NOT_FOUND_CODE, 404)
    this.reason = reason
  }
}

/**
 * The inbox a chat customer's event goes through: the one of their latest
 * conversation, the same pick `metaCapiEvents.create` makes. The customer must
 * be inside the member's contact scope (a contact outside it is the same 404 a
 * missing one gets), and a customer who never chatted has no conversation.
 * `inboxId` names the inbox when the customer chats on several; omitted, the
 * most recent one.
 */
export async function resolveContactDestination(
  context: MemberScopeContext,
  contactIdentifier: string,
  inboxId?: string,
) {
  const contactId = await contactIdFor(context, contactIdentifier).catch(
    (error: unknown) => {
      throw error instanceof ChatbotXException && error.code === "notFound"
        ? new NotFoundWithReason(notFoundReason.contact, error.message)
        : error
    },
  )
  const workspaceId = context.workspace.id
  const conversation = await conversationService.findByContactWithInboxes({
    contactId,
    workspaceId,
    includeReviews: true,
  })
  if (!conversation) {
    throw new NotFoundWithReason(
      notFoundReason.conversation,
      "Conversation not found",
    )
  }
  const contactInbox =
    await conversationService.resolveContactInboxForConversation({
      conversation,
      workspaceId,
      inboxId,
    })
  return {
    conversation,
    contactInbox,
    // A live inbox is named by its channel and id alone.
    destinationKey: metaDestinationKey({
      channel: contactInbox.channel,
      inboxId: contactInbox.inboxId,
      integrationId: "",
    }),
  }
}

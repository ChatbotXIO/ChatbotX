import {
  conversationService,
  type OrderContactRef,
} from "@chatbotx.io/business"
import {
  assertConversationAccessForCaller,
  contactIdFor,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"

/**
 * Who a typed-in order is for: the customer of a conversation the caller may
 * see (the order then belongs to that conversation's channel, where the
 * confirmation goes), else a contact identifier (`id:`, `email:`, `phone:`)
 * the caller may see, else nobody. Shared by `orders.create` and the Inbox's create order action.
 */
export const resolveOrderContact = async (
  context: MemberScopeContext,
  input: { conversationId?: string | null; contact?: string | null },
): Promise<OrderContactRef> => {
  const workspaceId = context.workspace.id
  if (input.conversationId) {
    const conversation = await assertConversationAccessForCaller(
      context,
      input.conversationId,
    )
    const contactInbox =
      await conversationService.resolveContactInboxForConversation({
        conversation,
        workspaceId,
      })
    return {
      contactId: conversation.contactId,
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
    }
  }
  if (input.contact) {
    // In the caller's contact scope, as every identifier of the public API.
    return { contactId: await contactIdFor(context, input.contact) }
  }
  return { contactId: null }
}

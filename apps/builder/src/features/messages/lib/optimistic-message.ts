import type { MessageResource } from "../schema/resource"

/**
 * The row the Inbox shows for an agent's text message while its send is queued,
 * replaced by the server's row when the message is created. Shared by the
 * composer (text-only sends) and the attachment runner (the first part of a
 * message with files).
 */
export const createOptimisticOutgoingMessage = (props: {
  id: string
  text: string
  clientId: string
  workspaceId: string
  conversationId: string
  senderId: string | null
}): MessageResource => ({
  text: props.text,
  id: props.id,
  createdAt: new Date(),
  updatedAt: new Date(),
  workspaceId: props.workspaceId,
  sourceId: null,
  contactInboxId: "",
  conversationId: props.conversationId,
  contentAttributes: null,
  messageType: "outgoing",
  contentType: "text",
  senderType: "user",
  senderId: props.senderId,
  clientId: props.clientId,
  deletedAt: null,
  type: "message",
  parentId: null,
  attributes: null,
  sendError: null,
})

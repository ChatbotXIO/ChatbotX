import type { ConversationField, ToolScalarType } from "./connection-types"

export const SCALAR_TYPE_LABEL_KEYS = {
  string: "metaBusinessAgent.toolEditor.types.string",
  integer: "metaBusinessAgent.toolEditor.types.integer",
  number: "metaBusinessAgent.toolEditor.types.number",
  boolean: "metaBusinessAgent.toolEditor.types.boolean",
} as const satisfies Record<ToolScalarType, string>

export const CONVERSATION_FIELD_LABEL_KEYS = {
  customerPhone:
    "metaBusinessAgent.toolEditor.conversationFields.customerPhone",
  customerPhoneNational:
    "metaBusinessAgent.toolEditor.conversationFields.customerPhoneNational",
  customerIdentityHash:
    "metaBusinessAgent.toolEditor.conversationFields.customerIdentityHash",
  currentStatusId:
    "metaBusinessAgent.toolEditor.conversationFields.currentStatusId",
  customerBsuid:
    "metaBusinessAgent.toolEditor.conversationFields.customerBsuid",
  customerMessage:
    "metaBusinessAgent.toolEditor.conversationFields.customerMessage",
  whatsappConversationId:
    "metaBusinessAgent.toolEditor.conversationFields.whatsappConversationId",
  whatsappMessageId:
    "metaBusinessAgent.toolEditor.conversationFields.whatsappMessageId",
  instagramUserId:
    "metaBusinessAgent.toolEditor.conversationFields.instagramUserId",
  instagramConversationId:
    "metaBusinessAgent.toolEditor.conversationFields.instagramConversationId",
  requestId: "metaBusinessAgent.toolEditor.conversationFields.requestId",
} as const satisfies Record<ConversationField, string>

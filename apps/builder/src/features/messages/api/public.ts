import {
  conversationService,
  messageService,
  resolveTemplateParams,
} from "@chatbotx.io/business"
import {
  ATTACHMENT_UPLOAD_INVALID_CODE,
  CHANNEL_POST_SHARE_REFUSED_CODE,
  IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE,
  PRODUCT_MESSAGE_UNRESOLVABLE_CODE,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import {
  ENGLISH_CALL_PERMISSION_MESSAGES,
  requestWhatsappCallPermission,
} from "@/features/integration-whatsapp/calling/lib/request-call-permission"
import { changeMessageAttributes } from "@/features/messages/actions/change-message-attributes.action"
import { deleteMessage } from "@/features/messages/actions/delete-message.action"
import { editMessage } from "@/features/messages/actions/edit-message.action"
import { getWhatsappFlowResponseView } from "@/features/messages/lib/get-whatsapp-flow-response"
import { sendWhatsappTemplateToConversation } from "@/features/messages/lib/send-whatsapp-template"
import { listMessages } from "@/features/messages/queries"
import {
  createAttachmentUploadRequest,
  createAttachmentUploadResponse,
} from "@/features/messages/schema/attachment-upload"
import { whatsappFlowResponseSchema } from "@/features/messages/schema/flow-response"
import {
  changeMessageAttributesRequest,
  createMessageRequest,
  editMessageRequest,
} from "@/features/messages/schema/mutation"
import { listMessagesResponse } from "@/features/messages/schema/query"
import { messageResourceWithRelations } from "@/features/messages/schema/resource"
import { withMessageTranslations } from "@/features/translation/lib/message-translations"
import { sendOutgoing } from "@/features/translation/lib/send-outgoing"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  attachmentUploadInvalid,
  channelPostShareRefused,
  imagesNotSupportedOnChannel,
  possibleErrorsOnClosedMessagingWindow,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnModeratingReviewMessage,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnResendingMessage,
  possibleErrorsOnReviewReply,
  possibleErrorsOnTranslatedSend,
  productMessageUnresolvable,
  reviewActionNotSupported,
  smsAttachmentsNotSupported,
  smsOptInRequired,
  voiceSendNotSupported,
} from "@/lib/orpc/orpc-error-helper"
import {
  assertConversationAccessForCaller,
  assertMemberMayStartFlow,
  resolveSenderForCaller,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  changeMessageAttributesPublicResponse,
  conversationIdPathParam,
  editMessagePublicResponse,
  listConversationMessagesPublicRequest,
  messageIdPathParam,
  messageIdWithCreatedAtParam,
  requestCallPermissionPublicRequest,
  resendMessagePublicResponse,
  sendWhatsappTemplatePublicRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")

const emailReplyParentNotFound = {
  message: "The requested email reply parent was not found",
  status: 404,
}

// Compile-time guard: `editMessagePublicResponse` is a hand-maintained mirror
// of `editMessage`'s return shape (an inline object literal, not itself a
// schema). oRPC output schemas silently strip unknown keys, so a field added
// to `editMessage`'s return without a matching field here would vanish from
// the public response with no runtime error — this assignment fails to
// typecheck instead the moment the two diverge.
type _EditMessagePublicResponseInSync =
  Awaited<ReturnType<typeof editMessage>> extends z.infer<
    typeof editMessagePublicResponse
  >
    ? true
    : never
const _editMessagePublicResponseInSync: _EditMessagePublicResponseInSync = true

export const messagesPublicRouter = {
  requestWhatsappCallPermission: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{conversationId}/whatsapp-call-permission",
      summary: "Request WhatsApp call permission",
      description:
        "Sends Meta's call-permission request into a WhatsApp conversation so the customer can allow the business to call. The answer arrives as a reply on the conversation and is stored per contact. Meta allows one request per 24 hours and two per 7 days for each customer; the limit is checked against Meta first and refused with its reason. `inboxId` pins the WhatsApp number to send from.",
      successStatus: 202,
      tags: ["Messages"],
    })
    .input(requestCallPermissionPublicRequest)
    .output(z.object({ queued: z.literal(true) }))
    .errors({
      ...possibleErrorsOnMutatingResource,
      reviewActionNotSupported,
    })
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.conversationId)
      const conversation = await conversationService.findByOrFail({
        where: { id: input.conversationId, workspaceId },
      })
      await requestWhatsappCallPermission({
        workspaceId,
        conversation,
        text: input.text,
        inboxId: input.inboxId,
        requireRequestedInbox: true,
        user: resolveSenderForCaller(context),
        messages: ENGLISH_CALL_PERMISSION_MESSAGES,
        sendFrom: "api",
      })
      return { queued: true as const }
    }),

  sendWhatsappTemplate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{conversationId}/whatsapp-template",
      summary: "Send WhatsApp template to conversation",
      description:
        "Queues one approved WhatsApp template into the conversation, bypassing the 24-hour window, so you can reach a customer who has not written recently. Pick the template with `whatsappTemplates.list` (status APPROVED, on the number you send from) and fill its parameters with `templateParams` (keys from `whatsappTemplates.get` `parameters`; omit for a template with none). `inboxId` chooses which WhatsApp number of the contact to send from; omit it to use the most recent. Delivery is asynchronous: a template that is not approved or belongs to another number fails in the worker and is not sent. The same holds for a payment-request template (Pix, Boleto, payment link, one-click) whose payment values are missing, malformed or do not match the template's payment buttons: the request is accepted (202) and the failure is reported as a `message:failed` event; nothing is sent to the customer and it is not retried. A template that fails for good is removed from the conversation and its error written to the workspace Error Log (`errorLogs.list`). This messages a real customer and may be billed by Meta.",
      successStatus: 202,
      tags: ["Messages"],
    })
    .input(sendWhatsappTemplatePublicRequest)
    .output(z.object({ queued: z.literal(true) }))
    .errors({
      ...possibleErrorsOnMutatingResource,
      reviewActionNotSupported,
    })
    .handler(async ({ context, input }) => {
      const { conversationId, templateParams, ...request } = input
      await assertConversationAccessForCaller(context, conversationId)
      const templateData = templateParams
        ? await resolveTemplateParams({
            workspaceId: context.workspace.id,
            channel: "whatsapp",
            templateId: request.templateId,
            values: templateParams,
            field: "templateParams",
          })
        : request.templateData
      const user = resolveSenderForCaller(context)
      await sendWhatsappTemplateToConversation({
        workspaceId: context.workspace.id,
        conversationId,
        request: { ...request, templateData },
        sender: user
          ? { initiatedBy: "user", adminId: user.id }
          : { initiatedBy: "api" },
        sendFrom: "api",
      })
      return { queued: true as const }
    }),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/{conversationId}/messages",
      summary: "List messages on conversation",
      description:
        "Lists messages on the given conversation, newest-related pagination via `cursor`. Use `conversations.get` first if you only have a contact identifier.",
      tags: ["Messages"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(listConversationMessagesPublicRequest)
    .output(listMessagesResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.conversationId)
      // `listForConversation` silently returns an empty page for an unknown
      // conversation id instead of throwing — validate existence explicitly
      // so this GET-by-id-shaped route can 404, per
      // public-spec-operations.test.ts's error-coverage sweep.
      await conversationService.findByOrFail({
        where: { id: input.conversationId, workspaceId },
      })
      return await listMessages(
        {
          workspaceId,
          conversationId: input.conversationId,
          perPage: input.perPage,
          cursor: input.cursor,
        },
        { includeTranslation: true },
      )
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/{conversationId}/messages/{messageId}",
      summary: "Get message on conversation",
      description:
        "Returns one message. Use `messages.list` to find its `messageId`/`createdAt` first.",
      tags: ["Messages"],
    })
    .input(messageIdWithCreatedAtParam)
    .output(messageResourceWithRelations)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      const message = await messageService.findByIdWithUrls({
        workspaceId: context.workspace.id,
        id: input.messageId,
        createdAt: input.createdAt,
        conversationId: input.conversationId,
      })
      const [withTranslation] = await withMessageTranslations(
        context.workspace.id,
        [message],
      )
      return withTranslation
    }),

  getFlowResponse: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/{conversationId}/messages/{messageId}/flow-response",
      summary: "Get WhatsApp Flow response",
      description:
        "Returns the answers of a WhatsApp Flow response message (`contentAttributes.type` = `whatsapp_flow_response`), each paired with the question as the Flow labels it, in the Flow's order. Take `messageId`/`createdAt` from `messages.list`. Labels come from the Flow JSON on Meta; when the Flow cannot be identified (e.g. it was sent by another app) `labelSource` is `fallback` and labels are humanized keys. File answers (PhotoPicker / DocumentPicker) have `kind` = `files`, one entry per file: `status` `stored` (with `url` and `size`), `failed` (with `failureReason`) or `unprocessed` (no stored copy to open: a response received before files were kept, or a kept file whose stored copy is gone; only `fileName`, `mimeType`, `mediaId`, and nothing more will arrive). 404 when the message is not a Flow response.",
      tags: ["Messages"],
    })
    .input(messageIdWithCreatedAtParam)
    .output(whatsappFlowResponseSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      return await getWhatsappFlowResponseView({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        messageId: input.messageId,
        createdAt: input.createdAt,
      })
    }),

  createAttachmentUpload: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messages/attachment-uploads",
      summary: "Create message attachment upload",
      description:
        "Step 1 of sending a file in a message: returns an `uploadId`, a presigned `uploadUrl` and the `contentType` to use. Step 2: `PUT` the file bytes to `uploadUrl` within 5 minutes with exactly that `Content-Type`. Step 3: send within 24 hours with `attachments: [{ uploadId }]` in `messages.create` or `contacts.sendMessage`; an upload not sent within a day is removed and answers `attachmentUploadInvalid` (`notUploaded`). It belongs to the workspace and to the caller (a member, or the token), not to a conversation, so it can be made before the conversation is known. An upload is used by at most one message. Files are at most 50 MB (`maxBytes`); an empty or larger file is refused here with `validation` (422).",
      successStatus: 201,
      tags: ["Messages"],
    })
    .input(createAttachmentUploadRequest)
    .output(createAttachmentUploadResponse)
    .errors(possibleErrorsOnCreatingResource)
    .handler(
      async ({ context, input }) =>
        await messageService.createAttachmentUpload({
          ...input,
          workspaceId: context.workspace.id,
          userId: resolveSenderForCaller(context)?.id ?? null,
        }),
    ),

  // `user` is omitted from `createOutgoing` — a workspace token has no user;
  // same as the already-public `contacts.sendMessage`
  // (contacts/api/public/messages.ts), which sends on the same underlying
  // service without one.
  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{conversationId}/messages",
      summary: "Send message on conversation",
      description:
        "Use this to reply in an existing conversation by conversationId. Sends an outgoing text, media or catalog product message (`products`, on channels with product messages such as WhatsApp; ids from `products.listSendable`) or post (`channelPost`, on channels that can send posts: Instagram sends the post card, Messenger a text with the post's name and link; ids from `channelPostManagement.list` with `shareableOnly=true`, refused with `channelPostShareRefused`, 422, `data.reason`) on an existing conversation. To message a contact without first resolving their conversation id, use `contacts.sendMessage` instead. Images are refused with `imagesNotSupportedOnChannel` (422, `data.reason`/`data.max`) where the channel can't carry them: Threads, Instagram and TikTok comment replies, or more than one image on a Messenger comment reply. SMS carries text only: any file is refused with `SMS_ATTACHMENTS_NOT_SUPPORTED` (422). To send files, create an upload with `messages.createAttachmentUpload`, PUT the bytes to its `uploadUrl`, then pass `attachments: [{ uploadId }, { mediaFileId }]` (1 to 10, in this order, with or without `text`); see `attachments` for the channel limits and `attachmentUploadInvalid` (422, `data.uploadId`/`data.reason`). To send a saved reply, pass its `text` and its `images[].mediaLibraryFileId` as `mediaFileIds` (from `savedReplies.list`). A send past the channel's messaging window is refused up front with `messagingWindowClosed` (409): read `contactInboxes[].messagingWindow` from `conversations.get`/`conversations.list` first; on WhatsApp send a template with `messages.sendWhatsappTemplate` instead. Delivery is asynchronous: if the channel finally rejects the message (after any retries), it is removed from the conversation — reading it by id then returns 404 — and the error is written to the workspace Error Log (`errorLogs.list`). Only messages a member sends from the Inbox are kept with their error.",
      successStatus: 201,
      tags: ["Messages"],
    })
    .input(createMessageRequest.and(conversationIdPathParam))
    .output(messageResourceWithRelations.nullable())
    .errors({
      ...possibleErrorsOnCreatingResource,
      [PRODUCT_MESSAGE_UNRESOLVABLE_CODE]: productMessageUnresolvable,
      [CHANNEL_POST_SHARE_REFUSED_CODE]: channelPostShareRefused,
      [IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE]: imagesNotSupportedOnChannel,
      [ATTACHMENT_UPLOAD_INVALID_CODE]: attachmentUploadInvalid,
      VOICE_SEND_NOT_SUPPORTED: voiceSendNotSupported,
      ...possibleErrorsOnReviewReply,
      SMS_OPT_IN_REQUIRED: smsOptInRequired,
      SMS_ATTACHMENTS_NOT_SUPPORTED: smsAttachmentsNotSupported,
      EMAIL_REPLY_PARENT_NOT_FOUND: emailReplyParentNotFound,
      ...possibleErrorsOnTranslatedSend,
      ...possibleErrorsOnClosedMessagingWindow,
    })
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id

      const conversation = await assertConversationAccessForCaller(
        context,
        input.conversationId,
      )

      const inboxId =
        "inboxId" in input && input.inboxId ? input.inboxId : undefined
      const contactInbox =
        await conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId,
          inboxId,
        })
      await assertMemberMayStartFlow(
        context,
        "flowId" in input ? input.flowId : undefined,
      )

      // A member's message is attributed to them (like the web inbox); a
      // workspace token has no user and sends unattributed, as before.
      const user = resolveSenderForCaller(context)

      return sendOutgoing({
        workspaceId,
        conversation,
        contactInbox,
        input,
        ...(user && { user }),
        sendFrom: "api",
      })
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/conversations/{conversationId}/messages/{messageId}",
      summary: "Edit comment message",
      description:
        "Edits the text of a comment-origin message (e.g. a Facebook/Instagram comment reply). Not usable for chat messages. In a review conversation an incoming message answers 422 `reviewMessageNotModeratable`; our own replies can be edited.",
      tags: ["Messages"],
    })
    .input(editMessageRequest.omit({ messageId: true }).and(messageIdPathParam))
    .output(editMessagePublicResponse)
    .errors({
      ...possibleErrorsOnMutatingResource,
      ...possibleErrorsOnModeratingReviewMessage,
    })
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      return editMessage({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        parsedInput: input,
      })
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/conversations/{conversationId}/messages/{messageId}",
      summary: "Delete comment message",
      description:
        "Permanently deletes a comment-origin message. Use `messages.list` to find its `messageId`/`createdAt` first. In a review conversation the review message itself answers 422 `reviewMessageNotModeratable`; comments under it and our own replies can be deleted.",
      successStatus: 204,
      tags: ["Messages"],
    })
    .input(messageIdWithCreatedAtParam)
    .errors({
      ...possibleErrorsOnDeletingResource,
      ...possibleErrorsOnModeratingReviewMessage,
    })
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      await deleteMessage({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        parsedInput: { id: input.messageId, createdAt: input.createdAt },
      })
    }),

  resend: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{conversationId}/messages/{messageId}/resend",
      summary: "Resend failed message",
      description:
        "Queues a message that failed to send for delivery again, whole (a message with several parts or files is resent in full). Only an outgoing message sent by a person or the API that failed and never reached the channel qualifies; a bot or flow message, a message that was delivered, and a public comment reply are refused with 409 `messageNotResendable`, as is a second resend while the first is queued. A private reply is resent as a DM. Use `messages.list` to find a failed message (its `sendError` is set) and its `messageId`/`createdAt`; the result shows up on the message as it is sent or fails again. Only messages sent from the Inbox stay in the conversation after failing (an API-sent message that fails is removed and logged to `errorLogs.list`), and a resend through this API of one that was not sent from the Inbox is removed if it fails again.",
      successStatus: 202,
      tags: ["Messages"],
    })
    .input(messageIdWithCreatedAtParam)
    .output(resendMessagePublicResponse)
    .errors(possibleErrorsOnResendingMessage)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      return await messageService.resendOutgoing({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        messageId: input.messageId,
        createdAt: input.createdAt,
        sendFrom: "api",
      })
    }),

  changeAttributes: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{conversationId}/messages/{messageId}/attributes",
      summary: "Change message liked/hidden attributes",
      description:
        "Toggles whether a comment-origin message is liked and/or hidden. Use `messages.list` to find its `messageId` first. In a review conversation only a comment under the review can be liked or hidden; the review message itself and our own replies answer 422 `reviewMessageNotModeratable`.",
      tags: ["Messages"],
    })
    .input(
      changeMessageAttributesRequest
        .omit({ messageId: true })
        .and(messageIdPathParam),
    )
    .output(changeMessageAttributesPublicResponse)
    .errors({
      ...possibleErrorsOnMutatingResource,
      ...possibleErrorsOnModeratingReviewMessage,
    })
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.conversationId)
      return changeMessageAttributes({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        parsedInput: input,
      })
    }),
}

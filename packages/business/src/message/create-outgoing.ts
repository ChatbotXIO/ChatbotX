import {
  REPLY_TARGET_CREATED_AT_KEY,
  SENT_FROM_INBOX_KEY,
} from "@chatbotx.io/database/partials"
import {
  type AttachmentParent,
  createMessageRepository,
  flowRepository,
  mediaLibraryFileRepository,
} from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
  UserModel,
} from "@chatbotx.io/database/types"
import {
  guessFileTypeFromMimeType,
  pathJoin,
  type UploadedFile,
  uploader,
  uploadMultipleFiles,
} from "@chatbotx.io/filesystem"
import type {
  SendChannelPostContent,
  SendProductsContent,
} from "@chatbotx.io/flow-config"
import {
  RealtimeEventType,
  routeForConversation,
} from "@chatbotx.io/realtime-protocol"
import type { MessageButtonTemplate } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { inboxAttachmentKind } from "@chatbotx.io/utils/inbox-attachment-rules"
import {
  checkInboxImages,
  type InboxReplyKind,
  isImageMimeType,
  resolveInboxReplyKind,
} from "@chatbotx.io/utils/inbox-image-support"
import {
  isSvgContentType,
  PLAIN_FILE_FIELDS,
} from "@chatbotx.io/utils/safe-content-type"
import { isManualSend, type SendFrom } from "@chatbotx.io/utils/send-from"
import {
  ChatJobAction,
  chatQueue,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { channelPostShareService } from "../channel-post/share.service"
import { contactService } from "../contact/service"
import { contactInboxService } from "../contact-inbox/service"
import { conversationService } from "../conversation/service"
import { conversationParticipantService } from "../conversation-participant/service"
import {
  ChatbotXException,
  ImagesNotSupportedOnChannelError,
  notFoundException,
  reviewActionNotSupportedException,
  reviewReplyTargetInvalidException,
  reviewReplyTargetRequiredException,
  SmsAttachmentsNotSupportedError,
  SmsOptInRequiredError,
  VoiceSendNotSupportedError,
  validationException,
} from "../errors"
import { logger } from "../logger"
import {
  queueMessageCreatedEvent,
  queueWorkspaceRealtimeEvent,
} from "../platform/realtime-broadcast"
import { resolveTenantSettings } from "../platform/settings"
import { productMessageService } from "../product-message/service"
import { reviewService } from "../review/service"
import { getPublicFileUrl } from "../utils"
import { recordAgentReply } from "../working-hours/agent-reply-metric"
import {
  allOrCleanUp,
  claimAttachmentUploads,
  copyAttachmentUploadsToFinalPlace,
  deleteStorageObjects,
  deleteTemporaryAttachmentObjects,
  type MessageAttachmentRef,
  type ResolvedAttachmentUpload,
} from "./attachment-upload"
import {
  assertChannelAcceptsAttachments,
  attachmentSource,
  type LibraryAttachmentFile,
  type OutgoingAttachment,
  resolveMediaLibraryFilesByIds,
  resolveOutgoingAttachments,
} from "./outgoing-attachments"

type CreateOutgoingInput = (
  | { flowId: string; nodeId?: string }
  | { products: SendProductsContent }
  | { channelPost: SendChannelPostContent }
  | {
      text?: string
      files?: File[]
      mediaFile?: {
        path: string
        url?: string
        mimeType: string
        name?: string | null
        size: number
      }
      mediaFileId?: string
      mediaFileIds?: string[]
      /**
       * One ordered list of presigned uploads and File Manager files, with
       * or without `text`. Exclusive with the fields above (the schema
       * enforces it).
       */
      attachments?: MessageAttachmentRef[]
    }
) & {
  inboxId?: string
  clientId?: string
  replyToMessageId?: string
  replyToMessageCreatedAt?: Date
  isPrivateReply?: boolean
  /**
   * Agent dismissed the WhatsApp standby lock: the worker skips the
   * thread-control send gate for this message.
   */
  bypassThreadControlLock?: boolean
  /**
   * Explicit content attributes for the created message row (e.g. the
   * WhatsApp `call_permission_request` marker read by the outgoing-message
   * handler). Overrides the `isPrivateReply`-derived default when set.
   */
  contentAttributes?: Record<string, unknown> | null
  /**
   * Buttons sent with the text, the same shape a flow's button message uses.
   * Pair them with a `contentAttributes` button template so the row (inbox
   * bubble, Messenger button template) shows them too. Server-side only — not
   * accepted from `messages.create` input.
   */
  quickReplies?: MessageButtonTemplate[]
  /**
   * The text keyword/automated-response rules match against instead of the
   * stored `text`. Inbox translation sends the customer-language translation
   * as the message and passes the agent's own sentence here, so an automation
   * keyed on what the agent typed still fires. Server-side only — not accepted
   * from `messages.create` input.
   */
  automationText?: string
}

const newConversationAttachmentPath = (
  workspaceId: string,
  conversationId: string,
): string =>
  pathJoin(
    `public/space/${workspaceId}/conversations/${conversationId}`,
    createId(),
  )

/**
 * Copies a Media Library file to `attachmentPath` (a conversation-scoped path
 * the caller allocated, so it knows the destination even when the copy rejects)
 * instead of reusing the Media Library file's own S3 key: attachments must
 * outlive the Media Library file they were picked from, since deleting that
 * file (or its folder) later must not break an already-sent message.
 */
const copyMediaLibraryFileToConversationAttachment = async (props: {
  mediaLibraryFile: LibraryAttachmentFile
  attachmentPath: string
}): Promise<UploadedFile> => {
  const { mediaLibraryFile, attachmentPath } = props

  await uploader.copyObject(mediaLibraryFile.path, attachmentPath)

  return {
    name: mediaLibraryFile.name,
    originPath: attachmentPath,
    size: mediaLibraryFile.size,
    ...(isSvgContentType(mediaLibraryFile.mimeType)
      ? PLAIN_FILE_FIELDS
      : {
          mimeType: mediaLibraryFile.mimeType,
          fileType: guessFileTypeFromMimeType(mediaLibraryFile.mimeType),
        }),
  }
}

const UNUSED_COPY_DELETE_FAILED = "failed to delete an unused attachment copy"

/**
 * Copies every file or none. Every destination is allocated before its copy
 * starts, so when one copy fails every attempted destination is deleted: a
 * rejected copy may still have written its object (the response can be lost).
 */
const copyLibraryFilesOrCleanUp = async (
  files: LibraryAttachmentFile[],
  workspaceId: string,
  conversationId: string,
): Promise<UploadedFile[]> => {
  const attempts = files.map((mediaLibraryFile) => ({
    mediaLibraryFile,
    attachmentPath: newConversationAttachmentPath(workspaceId, conversationId),
  }))
  return await allOrCleanUp(
    attempts.map((attempt) =>
      copyMediaLibraryFileToConversationAttachment(attempt),
    ),
    attempts.map((attempt) => attempt.attachmentPath),
    UNUSED_COPY_DELETE_FAILED,
  )
}

/**
 * Loads the Media Library rows a send refers to (by path, id or ids), each
 * scoped to the workspace so a caller can't reference another workspace's
 * storage object.
 */
const resolveMediaLibraryFiles = async (
  workspaceId: string,
  input: CreateOutgoingInput,
): Promise<LibraryAttachmentFile[]> => {
  if ("mediaFile" in input && input.mediaFile) {
    // Legacy path-based selection, still used by public oRPC APIs.
    const mediaLibraryFile = await mediaLibraryFileRepository.findByPath({
      workspaceId,
      path: input.mediaFile.path,
    })
    if (!mediaLibraryFile) {
      throw new ChatbotXException("Media library file not found")
    }
    return [mediaLibraryFile]
  }

  let mediaFileIds: string[] = []
  if ("mediaFileId" in input && input.mediaFileId) {
    mediaFileIds = [input.mediaFileId]
  } else if ("mediaFileIds" in input && input.mediaFileIds) {
    mediaFileIds = input.mediaFileIds
  }
  if (mediaFileIds.length === 0) {
    return []
  }

  return await resolveMediaLibraryFilesByIds(workspaceId, mediaFileIds)
}

const hasDeviceFiles = (input: CreateOutgoingInput): boolean =>
  "files" in input && Boolean(input.files) && (input.files?.length ?? 0) > 0

/** The mime types of the files a send carries: attachments, else device files, else File Manager files. */
const sentMimeTypes = (
  input: CreateOutgoingInput,
  mediaLibraryFiles: LibraryAttachmentFile[],
  attachments: OutgoingAttachment[],
): string[] => {
  if (attachments.length > 0) {
    return attachments.map((item) => attachmentSource(item).mimeType)
  }
  if ("files" in input && input.files && input.files.length > 0) {
    return input.files.map((file) => file.type)
  }
  return mediaLibraryFiles.map((file) => file.mimeType)
}

/**
 * A review reply carries at most one image: more than one attachment, or one
 * that is not an image, is refused (Messenger takes only the first attachment
 * of a comment reply and a review comment has no other kind).
 */
const assertReviewReplyAttachments = (
  input: CreateOutgoingInput,
  mediaLibraryFiles: LibraryAttachmentFile[],
  attachments: OutgoingAttachment[],
): void => {
  const mimeTypes = sentMimeTypes(input, mediaLibraryFiles, attachments)
  if (
    mimeTypes.length > 1 ||
    !mimeTypes.every((mimeType) => inboxAttachmentKind(mimeType) === "image")
  ) {
    throw validationException(
      "attachments",
      "A review reply can carry one image only",
    )
  }
}

/**
 * Refuses images where the channel can't deliver them (Threads, Instagram
 * and TikTok comment replies) or more than it can carry (one on a Messenger
 * comment reply), instead of letting the send handler drop them silently.
 */
const assertChannelAcceptsImages = (props: {
  channel: string
  kind: InboxReplyKind
  imageCount: number
}) => {
  const channel = channelTypes.safeParse(props.channel)
  // A channel string outside the enum has no known limits — let the send
  // handler decide, as before.
  if (!channel.success) {
    return
  }
  const result = checkInboxImages({ ...props, channel: channel.data })
  if (!result.ok) {
    throw new ImagesNotSupportedOnChannelError({
      reason: result.reason,
      channel: props.channel,
      max: result.max,
    })
  }
}

/** Carries the bypass flag to the send worker via `metadata`. */
const withBypassThreadControlLock = (
  contentAttributes: Record<string, unknown> | null,
  bypass: boolean | undefined,
): Record<string, unknown> | null => {
  if (bypass !== true) {
    return contentAttributes
  }
  const metadata = contentAttributes?.metadata
  return {
    ...contentAttributes,
    metadata: {
      ...(typeof metadata === "object" && metadata !== null ? metadata : {}),
      bypassThreadControlLock: true,
    },
  }
}

const ENQUEUE_FAILED_SEND_ERROR = "Could not queue the message for delivery"

/**
 * The row exists and `messageCreated` has already gone to every open tab, so a
 * failed enqueue must settle the row and tell those tabs, or they would show a
 * message that is neither sent nor marked failed. A member's Inbox message
 * keeps the failed state (it can be resent); any other (`api`) is removed for
 * good — its caller gets the enqueue error back directly. Bookkeeping only: it
 * never replaces the enqueue error.
 */
const recordEnqueueFailure = async (input: {
  repository: Awaited<ReturnType<typeof createMessageRepository>>
  message: AttachmentParent
  conversation: ConversationModel
  clientId: string | undefined
  sendFrom: SendFrom
}): Promise<void> => {
  const { repository, message, conversation, clientId } = input
  try {
    if (input.sendFrom !== "inbox") {
      await repository.hardDeleteById(message)
      await queueWorkspaceRealtimeEvent(message.workspaceId, {
        eventType: RealtimeEventType.messageRemoved,
        data: { messageIds: [message.id] },
        route: routeForConversation(conversation),
      })
      return
    }
    await repository.updateSendError(
      message.id,
      ENQUEUE_FAILED_SEND_ERROR,
      message.workspaceId,
      message.createdAt,
    )
    await queueWorkspaceRealtimeEvent(message.workspaceId, {
      eventType: RealtimeEventType.messageFailed,
      data: {
        messageId: message.id,
        clientId,
        error: ENQUEUE_FAILED_SEND_ERROR,
      },
      route: routeForConversation(conversation),
    })
  } catch (err) {
    logger.error(
      { err, messageId: message.id, workspaceId: message.workspaceId },
      "Failed to record an enqueue failure on the outgoing message",
    )
  }
}

/**
 * Stamps where a message was sent from: `true` for a member's Inbox message, so
 * a failed send keeps it (see `isSentFromInbox`), `false` for the API. A row
 * with no stamp at all is older than the marker (see `isLegacyMemberMessage`).
 */
const withSentFromInbox = (
  contentAttributes: Record<string, unknown> | null,
  sendFrom: SendFrom,
): Record<string, unknown> | null => ({
  ...contentAttributes,
  [SENT_FROM_INBOX_KEY]: sendFrom === "inbox",
})

/**
 * A private reply answers a comment stored in the commenter's own conversation,
 * and the row keeps only that comment's id. Its createdAt (the shard key needed
 * to find it again) is kept here so a failed private reply can be resent.
 */
const withReplyTargetCreatedAt = (
  contentAttributes: Record<string, unknown> | null,
  isPrivateReply: boolean | undefined,
  replyToMessageCreatedAt: Date | undefined,
): Record<string, unknown> | null =>
  isPrivateReply && replyToMessageCreatedAt
    ? {
        ...contentAttributes,
        [REPLY_TARGET_CREATED_AT_KEY]: replyToMessageCreatedAt.toISOString(),
      }
    : contentAttributes

/**
 * A review thread takes one thing from here: a public reply to one of its own
 * live comments. Everything else (a flow, products, a post, a private reply,
 * buttons, caller attributes, a message with no target that would go out as a
 * DM) is refused before any row exists, and so is a reply the review cannot
 * take (removed, inbox disconnected or another inbox, `assertReplyable`).
 */
const assertReviewReply = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  input: CreateOutgoingInput
}): Promise<void> => {
  const { conversation, contactInbox, input } = props
  if (
    "flowId" in input ||
    "products" in input ||
    "channelPost" in input ||
    input.isPrivateReply ||
    input.quickReplies ||
    input.contentAttributes
  ) {
    throw reviewActionNotSupportedException()
  }
  if (!(input.replyToMessageId && input.replyToMessageCreatedAt)) {
    throw reviewReplyTargetRequiredException()
  }
  const parent = await (await createMessageRepository()).findById({
    id: input.replyToMessageId,
    createdAt: input.replyToMessageCreatedAt,
    workspaceId: conversation.workspaceId,
  })
  if (
    !parent ||
    parent.conversationId !== conversation.id ||
    parent.type !== "comment" ||
    parent.deletedAt
  ) {
    throw reviewReplyTargetInvalidException()
  }
  await reviewService.assertReplyable({
    workspaceId: conversation.workspaceId,
    sourceId: conversation.sourceId,
    contactInbox,
  })
}

/** A private reply names a comment of another conversation; a comment of a review thread is not offered one. */
const assertPrivateReplyParentIsNotReview = async (props: {
  conversation: ConversationModel
  input: CreateOutgoingInput
}): Promise<void> => {
  const { conversation, input } = props
  if (
    !(
      input.isPrivateReply &&
      input.replyToMessageId &&
      input.replyToMessageCreatedAt
    )
  ) {
    return
  }
  const parent = await (await createMessageRepository()).findById({
    id: input.replyToMessageId,
    createdAt: input.replyToMessageCreatedAt,
    workspaceId: conversation.workspaceId,
  })
  if (!parent) {
    return
  }
  const parentConversation = await conversationService.findBy({
    where: { id: parent.conversationId, workspaceId: conversation.workspaceId },
  })
  reviewService.assertDirectMessageAllowed({
    sourceId: parentConversation?.sourceId,
  })
}

export const createOutgoing = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  input: CreateOutgoingInput
  user?: Pick<UserModel, "id">
  /**
   * `inbox` — a member in the builder's Inbox: a failed send keeps the
   * message with its error. `api` — the Public API/CLI/MCP or a system send
   * (order notifications): a failed message is removed and its error goes to
   * the Error Log.
   */
  sendFrom: SendFrom
}) => {
  const {
    conversation,
    input: parsedInput,
    user,
    contactInbox,
    sendFrom,
  } = props
  const sender = user
    ? ({ kind: "agent", userId: user.id } as const)
    : ({ kind: "other" } as const)

  // Only a member (Inbox) or API/CLI/MCP send is refused — a message or a
  // manual "send flow" alike; a bot/automation send has no `sendFrom` and is
  // never blocked. Refused before any row exists or any flow is enqueued.
  if (contactInbox.channel === "voice" && isManualSend(sendFrom)) {
    throw new VoiceSendNotSupportedError()
  }

  const isReviewThread =
    conversationKindOfSource(conversation.sourceId) === "review"
  if (isReviewThread) {
    await assertReviewReply({
      conversation,
      contactInbox,
      input: parsedInput,
    })
  } else {
    await assertPrivateReplyParentIsNotReview({
      conversation,
      input: parsedInput,
    })
  }

  // SMS needs recorded consent. Checked uncached, before any row exists or any
  // flow is enqueued; bot sends are covered by the worker's last-line gate.
  if (
    contactInbox.channel === "sms" &&
    isManualSend(sendFrom) &&
    !(await contactService.findSmsOptIn({
      workspaceId: conversation.workspaceId,
      id: contactInbox.contactId,
    }))
  ) {
    throw new SmsOptInRequiredError()
  }

  if ("flowId" in parsedInput) {
    // The worker resolves the flow inside the conversation's workspace and
    // fails asynchronously when it is missing; reject it here so the caller
    // gets a 404 instead of a 204 for a send that can never happen.
    if (
      !(await flowRepository.existsInWorkspace({
        workspaceId: conversation.workspaceId,
        id: parsedInput.flowId,
      }))
    ) {
      throw notFoundException("Flow not found")
    }
    await integrationQueue.add(IntegrationJobAction.sendFlow, {
      type: IntegrationJobAction.sendFlow,
      data: {
        conversationId: conversation,
        contactInboxId: contactInbox,
        flowId: parsedInput.flowId,
        nodeId: parsedInput.nodeId,
        sendFrom,
        sentByUserId: user?.id,
      },
    })
    // Claimed only after a successful enqueue so a failed send keeps the
    // window open. An inbox "send flow" counts as a human reply.
    // Sending the flow is the member's reply even if it later branches or
    // delays, so it is recorded here, not when each step is delivered.
    const repliedAt = new Date()
    await Promise.all([
      recordAgentReply({
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
        contactInbox,
        at: repliedAt,
        sender,
        eventId: `reply:flow:${createId()}`,
      }),
      user &&
        conversationParticipantService.recordReply({
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          userId: user.id,
          at: repliedAt,
        }),
    ])
    return null
  }

  // A product message is a standalone DM; a comment reply would be routed to
  // the comment handler, which cannot send it.
  if (
    "products" in parsedInput &&
    (parsedInput.replyToMessageId || parsedInput.isPrivateReply)
  ) {
    throw validationException(
      "products",
      "Products can't be sent as a comment reply",
    )
  }
  // Resolved before any row exists, so a message that cannot be sent leaves
  // nothing behind. A caller asked for exactly these products, so a message
  // that would go out without some of them is refused rather than trimmed.
  const productMessage =
    "products" in parsedInput
      ? await productMessageService.prepareOutgoing({
          workspaceId: conversation.workspaceId,
          channel: contactInbox.channel,
          content: parsedInput.products,
          onMissing: "reject",
        })
      : undefined

  // A post share is a standalone DM, like products.
  if (
    "channelPost" in parsedInput &&
    (parsedInput.replyToMessageId || parsedInput.isPrivateReply)
  ) {
    throw validationException(
      "channelPost",
      "A post can't be sent as a comment reply",
    )
  }
  // Resolved and checked before any row exists, so a post the channel cannot
  // send (removed, another inbox's, no link) leaves nothing behind. The worker
  // checks it again when the queued send runs.
  const channelPostShare =
    "channelPost" in parsedInput
      ? await channelPostShareService.prepareOutgoing({
          workspaceId: conversation.workspaceId,
          inboxId: contactInbox.inboxId,
          channel: contactInbox.channel,
          channelPostId: parsedInput.channelPost.channelPostId,
        })
      : undefined

  // Resolved and checked before any row or object exists, so a send the
  // channel cannot deliver is refused instead of silently losing its images.
  // Device files win over media library ids (as the upload branch below
  // does), so ids sent alongside files are never looked up.
  const mediaLibraryFiles = hasDeviceFiles(parsedInput)
    ? []
    : await resolveMediaLibraryFiles(conversation.workspaceId, parsedInput)
  const outgoingAttachments =
    "attachments" in parsedInput && parsedInput.attachments
      ? await resolveOutgoingAttachments({
          workspaceId: conversation.workspaceId,
          userId: user?.id ?? null,
          refs: parsedInput.attachments,
        })
      : []
  if (isReviewThread) {
    assertReviewReplyAttachments(
      parsedInput,
      mediaLibraryFiles,
      outgoingAttachments,
    )
  }
  // SMS sends text only: any file (an image, a PDF, audio) would be dropped by
  // the handler while the message showed it as sent, so refuse it up front.
  if (
    contactInbox.channel === "sms" &&
    (hasDeviceFiles(parsedInput) ||
      mediaLibraryFiles.length > 0 ||
      outgoingAttachments.length > 0)
  ) {
    throw new SmsAttachmentsNotSupportedError()
  }
  const parsedChannel = channelTypes.safeParse(contactInbox.channel)
  const replyKind = resolveInboxReplyKind({
    channel: parsedChannel.data,
    hasReplyTarget: Boolean(parsedInput.replyToMessageId),
    isPrivateReply: Boolean(parsedInput.isPrivateReply),
  })
  assertChannelAcceptsImages({
    channel: contactInbox.channel,
    kind: replyKind,
    imageCount: sentMimeTypes(
      parsedInput,
      mediaLibraryFiles,
      outgoingAttachments,
    ).filter((mimeType) => isImageMimeType(mimeType)).length,
  })
  if (outgoingAttachments.length > 0 && parsedChannel.success) {
    assertChannelAcceptsAttachments({
      channel: parsedChannel.data,
      kind: replyKind,
      text: "text" in parsedInput ? parsedInput.text : undefined,
      attachments: outgoingAttachments,
    })
  }

  const { storageUrl } = await resolveTenantSettings({
    workspaceId: conversation.workspaceId,
  })

  // A private reply is a DM to the commenter, not a reply within the
  // post/comment thread — Meta delivers it to the contact's inbox, not the
  // post. Route the outgoing message row (and its conversation-scoped side
  // effects below) to the contact's DM conversation instead of whichever
  // conversation is currently open, creating it if this is their first DM.
  const targetConversation = parsedInput.isPrivateReply
    ? await conversationService.findOrCreate({
        workspaceId: conversation.workspaceId,
        contactId: contactInbox.contactId,
        sourceId: null,
      })
    : conversation

  const isSmtpEmailReply =
    contactInbox.channel === "smtp" && Boolean(parsedInput.replyToMessageId)
  if (isSmtpEmailReply && parsedInput.replyToMessageId) {
    await conversationService.findEmailReplyParent({
      conversation: targetConversation,
      contactInboxId: contactInbox.id,
      replyToMessageId: parsedInput.replyToMessageId,
    })
  }

  let uploadedFiles: UploadedFile[] = []
  let sentUploads: ResolvedAttachmentUpload[] = []
  if (
    "files" in parsedInput &&
    parsedInput.files &&
    parsedInput.files.length > 0
  ) {
    uploadedFiles = await uploadMultipleFiles(
      parsedInput.files,
      `public/space/${conversation.workspaceId}/conversations/${targetConversation.id}`,
    )
  } else if (outgoingAttachments.length > 0) {
    const uploads = outgoingAttachments.flatMap((item) =>
      "upload" in item ? [item.upload] : [],
    )
    // File Manager copies first, then the uploads: copy before claim, so a
    // failed copy claims nothing and the send can be retried. The claim is never
    // released (see `claimAttachmentUploads`).
    const libraryItems = outgoingAttachments.filter(
      (item) => "libraryFile" in item,
    )
    const libraryFiles = await copyLibraryFilesOrCleanUp(
      libraryItems.map((item) => item.libraryFile),
      conversation.workspaceId,
      targetConversation.id,
    )
    // Every File Manager copy has a path new to this attempt, so when nothing
    // sends them (an upload copy or the claim fails, no message is created)
    // they are deleted again. The upload copies are cleaned by their own step.
    try {
      if (uploads.length > 0) {
        await copyAttachmentUploadsToFinalPlace({
          workspaceId: conversation.workspaceId,
          uploads,
        })
        await claimAttachmentUploads({
          workspaceId: conversation.workspaceId,
          uploads,
        })
      }
    } catch (error) {
      await deleteStorageObjects(
        libraryFiles.map((copy) => copy.originPath),
        UNUSED_COPY_DELETE_FAILED,
      )
      throw error
    }
    // One copy per File Manager entry, in order (`copyLibraryFilesOrCleanUp`).
    let libraryIndex = 0
    uploadedFiles = outgoingAttachments.map((item): UploadedFile => {
      if (!("upload" in item)) {
        return libraryFiles[libraryIndex++]
      }
      const { upload } = item
      return {
        name: upload.name,
        mimeType: upload.mimeType,
        originPath: upload.originPath,
        size: upload.size,
        fileType: upload.fileType,
        width: upload.width,
        height: upload.height,
      }
    })
    sentUploads = uploads
  } else if (mediaLibraryFiles.length > 0) {
    uploadedFiles = await copyLibraryFilesOrCleanUp(
      mediaLibraryFiles,
      conversation.workspaceId,
      targetConversation.id,
    )
  }

  const repository = await createMessageRepository()
  const parentId = isSmtpEmailReply
    ? null
    : (parsedInput.replyToMessageId ?? null)

  const plainText = "text" in parsedInput ? (parsedInput.text ?? null) : null

  const now = new Date()
  const baseContentAttributes = withSentFromInbox(
    withReplyTargetCreatedAt(
      withBypassThreadControlLock(
        productMessage?.contentAttributes ??
          channelPostShare?.contentAttributes ??
          parsedInput.contentAttributes ??
          (parsedInput.isPrivateReply ? { isPrivateReply: true } : null),
        parsedInput.bypassThreadControlLock,
      ),
      parsedInput.isPrivateReply,
      parsedInput.replyToMessageCreatedAt,
    ),
    sendFrom,
  )
  const contentAttributes = isSmtpEmailReply
    ? {
        ...(baseContentAttributes ?? {}),
        emailReplyToMessageId: parsedInput.replyToMessageId,
      }
    : baseContentAttributes
  const messageInput = {
    text: productMessage
      ? productMessage.text
      : (channelPostShare?.text ?? plainText),
    messageType: "outgoing" as const,
    workspaceId: conversation.workspaceId,
    conversationId: targetConversation.id,
    senderType: user ? ("user" as const) : ("api" as const),
    senderId: user?.id ?? null,
    contactInboxId: contactInbox.id,
    contentType: "text" as const,
    createdAt: now,
    type:
      parsedInput.replyToMessageId && !isSmtpEmailReply
        ? ("comment" as const)
        : ("message" as const),
    parentId,
    contentAttributes,
  }

  const attachmentInputs = uploadedFiles.map((file) => ({
    workspaceId: conversation.workspaceId,
    conversationId: targetConversation.id,
    ...file,
  }))

  const message =
    attachmentInputs.length > 0
      ? await repository.createWithAttachments(messageInput, attachmentInputs)
      : await repository.create(messageInput)

  // The sent files stay at their final place; only the temporary objects go.
  await deleteTemporaryAttachmentObjects(sentUploads)

  await contactInboxService.updateTracking({
    contactInboxId: contactInbox.id,
    contactId: contactInbox.contactId,
    workspaceId: conversation.workspaceId,
    data: {
      firstInteractionAt: message.createdAt,
      lastMessageAt: message.createdAt,
    },
  })

  const attachments =
    "attachments" in message && Array.isArray(message.attachments)
      ? message.attachments
      : []
  const messageWithAttachments = {
    ...message,
    attachments: attachments.map((attachment) => ({
      ...attachment,
      url: getPublicFileUrl(attachment.originPath, storageUrl),
    })),
  }

  await queueMessageCreatedEvent(
    messageWithAttachments.workspaceId,
    {
      ...messageWithAttachments,
      clientId: parsedInput.clientId,
    },
    targetConversation,
  )

  const jobs: {
    jobType: (typeof ChatJobAction)[keyof typeof ChatJobAction]
    promise: Promise<unknown>
  }[] = [
    {
      jobType: ChatJobAction.sendChannelMessage,
      promise: chatQueue.add(
        ChatJobAction.sendChannelMessage,
        {
          type: ChatJobAction.sendChannelMessage,
          data: {
            conversation: targetConversation,
            contactInbox,
            message: {
              ...messageWithAttachments,
              clientId: parsedInput.clientId,
              parentCreatedAt: parsedInput.replyToMessageCreatedAt ?? null,
            },
            quickReplies: parsedInput.quickReplies,
            sendFrom,
          },
        },
        ...(contactInbox.channel === "threads" && message.type === "comment"
          ? [{ attempts: 1 }]
          : []),
      ),
    },
    ...(user &&
    messageInput.text &&
    !productMessage &&
    !channelPostShare &&
    !isReviewThread
      ? [
          {
            jobType: ChatJobAction.checkOutboundAutomatedResponse,
            promise: chatQueue.add(
              ChatJobAction.checkOutboundAutomatedResponse,
              {
                type: ChatJobAction.checkOutboundAutomatedResponse,
                data: {
                  conversation: targetConversation,
                  contactInbox,
                  message: {
                    id: message.id,
                    text: parsedInput.automationText ?? messageInput.text,
                  },
                },
              },
            ),
          },
        ]
      : []),
  ]

  const results = await Promise.allSettled(jobs.map((job) => job.promise))

  let sendChannelMessageError: unknown
  for (const [index, result] of results.entries()) {
    if (result.status !== "rejected") {
      continue
    }
    const { jobType } = jobs[index]
    logger.error(
      {
        err: result.reason,
        workspaceId: conversation.workspaceId,
        conversationId: targetConversation.id,
        jobType,
      },
      "Failed to enqueue outgoing-message job",
    )
    if (jobType === ChatJobAction.sendChannelMessage) {
      sendChannelMessageError = result.reason
    }
  }

  // The message row already exists at this point; if the enqueue that
  // actually delivers it to the channel failed, the caller must see an
  // error instead of a false "sent" success — the row stays for retry.
  if (sendChannelMessageError !== undefined) {
    await recordEnqueueFailure({
      repository,
      message,
      conversation: targetConversation,
      clientId: parsedInput.clientId,
      sendFrom,
    })
    throw sendChannelMessageError
  }

  await recordAgentReply({
    conversationId: targetConversation.id,
    workspaceId: conversation.workspaceId,
    contactInbox,
    at: now,
    sender,
    eventId: `reply:${message.id}`,
  })

  return messageWithAttachments
}

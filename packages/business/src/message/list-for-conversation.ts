import { publicMessageAttributes } from "@chatbotx.io/database/partials"
import {
  createMessageRepository,
  type MessageWithAttachments,
  type PaginatedMessages,
  type PaginationCursor,
} from "@chatbotx.io/database/repositories"
import { uploader } from "@chatbotx.io/filesystem"
import { contactInboxService } from "../contact-inbox/service"
import { notFoundException, validationException } from "../errors"
import { logger } from "../logger"
import { resolveAttachmentFallbackUrl, resolveMediaUrl } from "../media"
import { HTTP_URL_RE } from "../utils"

type PresignedAttachmentUrls = {
  url: string | null
  // Proxy URL to try when `url` fails to load; null when there is no recovery
  // path for this attachment.
  fallbackUrl: string | null
}

async function presignAttachments<T extends { id: string; originPath: string }>(
  attachments: T[],
  context: { channel: string; workspaceId: string; messageCreatedAt: Date },
): Promise<Array<T & PresignedAttachmentUrls>> {
  return await Promise.all(
    attachments.map(async (attachment) => {
      const ref = {
        workspaceId: context.workspaceId,
        attachmentId: attachment.id,
        originPath: attachment.originPath,
        channel: context.channel,
        messageCreatedAt: context.messageCreatedAt,
      }
      let url: string | null = null
      try {
        url = await resolveMediaUrl({ kind: "attachment", ...ref }, (key) =>
          HTTP_URL_RE.test(key) ? key : uploader.getPresignedDownload(key),
        )
      } catch (err) {
        // One unresolvable attachment (bad key, signer/host failure) must not
        // reject the whole page; drop just this attachment's URL.
        logger.warn(
          {
            err,
            attachmentId: attachment.id,
            workspaceId: context.workspaceId,
          },
          "Failed to resolve attachment media URL; omitting",
        )
      }
      let fallbackUrl: string | null = null
      try {
        fallbackUrl = await resolveAttachmentFallbackUrl(ref)
      } catch (err) {
        // The fallback is best-effort: losing it only costs the client its
        // recovery path, never the primary URL.
        logger.warn(
          {
            err,
            attachmentId: attachment.id,
            workspaceId: context.workspaceId,
          },
          "Failed to resolve attachment fallback URL; omitting",
        )
      }
      return { ...attachment, url, fallbackUrl }
    }),
  )
}

/**
 * Resolves a message's attachment URLs from data the caller already holds
 * (no DB read, no download): a stored object gets a presigned URL, a pending
 * (lazily-ingested) one the signed media proxy URL. Used wherever a message
 * is handed to a client directly, e.g. the realtime push of a new message.
 */
export async function withResolvedAttachmentUrls(
  message: MessageWithAttachments,
  context: { channel: string; workspaceId: string },
): Promise<MessageWithPresignedAttachments> {
  return {
    ...message,
    contentAttributes: publicMessageAttributes(message.contentAttributes),
    attachments: await presignAttachments(message.attachments, {
      ...context,
      messageCreatedAt: message.createdAt,
    }),
  }
}

const loadContactInboxChannels = async (
  messages: readonly Pick<MessageWithAttachments, "contactInboxId">[],
  workspaceId: string,
): Promise<Map<string, string>> => {
  const contactInboxIds = [
    ...new Set(messages.map((message) => message.contactInboxId)),
  ]
  if (contactInboxIds.length === 0) {
    return new Map()
  }
  const contactInboxes = await contactInboxService.findManyByIds({
    workspaceId,
    ids: contactInboxIds,
  })
  return new Map(
    contactInboxes.map((contactInbox) => [
      contactInbox.id,
      contactInbox.channel,
    ]),
  )
}

export type ListForConversationInput = {
  workspaceId: string
  conversationId?: string
  contactInboxId?: string
  cursor?: PaginationCursor
  limit: number
}

export type MessageWithPresignedAttachments = Omit<
  MessageWithAttachments,
  "attachments"
> & {
  attachments: Array<
    MessageWithAttachments["attachments"][number] & PresignedAttachmentUrls
  >
}

export type ListForConversationResult = {
  data: MessageWithPresignedAttachments[]
  nextCursor: PaginationCursor | null
}

export async function listForConversation(
  input: ListForConversationInput,
): Promise<ListForConversationResult> {
  const { contactInboxId, conversationId, workspaceId } = input
  // The first page sends no cursor: any default (such as the contact inbox's
  // `lastMessageAt`) can be older than a message that is already stored and
  // would hide it. The repository anchors it at the time of the request.
  const pagination = { cursor: input.cursor, limit: input.limit }
  const repository = await createMessageRepository()
  let result: PaginatedMessages
  if (conversationId) {
    result = await repository.listByConversation({
      contactInboxId,
      conversationId,
      pagination,
      workspaceId,
    })
  } else if (contactInboxId) {
    result = await repository.listByContactInbox({
      contactInboxId,
      pagination,
      workspaceId,
    })
  } else {
    throw validationException(
      "conversationId",
      "A conversation or a contact inbox is required",
    )
  }

  if (result.data.length === 0) {
    return { data: [], nextCursor: null }
  }

  const channelByContactInboxId = await loadContactInboxChannels(
    result.data,
    input.workspaceId,
  )
  const data = await Promise.all(
    result.data.map((message) =>
      withResolvedAttachmentUrls(message, {
        workspaceId: input.workspaceId,
        channel: channelByContactInboxId.get(message.contactInboxId) ?? "",
      }),
    ),
  )

  return { data, nextCursor: result.nextCursor }
}

export async function findForContact(input: {
  messageId: string
  conversationId: string
  workspaceId: string
}): Promise<MessageWithPresignedAttachments> {
  const { messageId, conversationId, workspaceId } = input
  const repository = await createMessageRepository()
  const message = await repository.findTriggerMessage({
    id: messageId,
    conversationId,
    workspaceId,
  })

  if (!message) {
    throw notFoundException("Message not found")
  }
  const channelByContactInboxId = await loadContactInboxChannels(
    [message],
    workspaceId,
  )

  return await withResolvedAttachmentUrls(message, {
    workspaceId,
    channel: channelByContactInboxId.get(message.contactInboxId) ?? "",
  })
}

/**
 * `conversationId` filters the lookup: two messages of one workspace can share
 * (id, createdAt) in different conversations, and LIMIT 1 would return either.
 */
export async function findByIdWithUrls(input: {
  workspaceId: string
  id: string
  createdAt: Date
  conversationId?: string
}): Promise<MessageWithPresignedAttachments> {
  const repository = await createMessageRepository()
  const message = await repository.findById({
    id: input.id,
    createdAt: input.createdAt,
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
  })

  if (!message) {
    throw notFoundException("Message not found")
  }
  const channelByContactInboxId = await loadContactInboxChannels(
    [message],
    input.workspaceId,
  )

  return await withResolvedAttachmentUrls(message, {
    workspaceId: input.workspaceId,
    channel: channelByContactInboxId.get(message.contactInboxId) ?? "",
  })
}

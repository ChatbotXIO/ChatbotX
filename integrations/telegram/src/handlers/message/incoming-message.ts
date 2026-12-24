import {
  type Context,
  contentTypes,
  getMediaStoragePrefix,
  guessFileTypeFromMimeType,
  type IncomingAttachment,
  type IncomingContact,
  type IncomingFileType,
  type IncomingMessage,
  messageTypes,
  type ReceivedMessageResult,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import type { ImageOptimizeProfile } from "@chatbotx.io/utils/image-optimize"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import { getTelegramFileUrl } from "../../apis/bot"
import { TelegramException } from "../../exception"
import { toTelegramChannelConversationId } from "../../lib/business-route"
import { logger } from "../../lib/logger"
import type {
  TelegramAuthValue,
  TelegramMessage,
  TelegramPhotoSize,
  TelegramSticker,
  TelegramUpdate,
} from "../../schema"
import { telegramUpdateSchema } from "../../schema"

// A venue also carries a `location`, so it is listed first.
const UNSUPPORTED_MESSAGE_KINDS = [
  "venue",
  "location",
  "contact",
  "poll",
  "dice",
  "video_note",
] as const satisfies ReadonlyArray<keyof TelegramMessage>

export const receiveMessage = async ({
  ctx,
  data,
}: {
  ctx: Context<TelegramAuthValue>
  data: {
    integrationType: string
    integrationIdentifier: string
    payload: unknown
  }
}): Promise<ReceivedMessageResult> => {
  const update = telegramUpdateSchema.parse(data.payload)

  if (update.callback_query) {
    return receiveCallbackQuery(update)
  }

  const message = update.message ?? update.business_message
  if (!message) {
    throw new TelegramException("No message or callback_query in update")
  }

  return await getMessageResult(ctx, message)
}

const getMessageResult = async (
  ctx: Context<TelegramAuthValue>,
  message: TelegramMessage,
): Promise<ReceivedMessageResult> => {
  // In a business account's chat (Telegram Business) the contact is always
  // the chat, and a message `from` someone else is the owner writing in a
  // Telegram app: stored as an outgoing agent message (see
  // `classifyTelegramBusinessMessage`).
  const isBusiness = Boolean(message.business_connection_id)
  const isOwnerEcho = isBusiness && message.from?.id !== message.chat.id
  const contactId = isBusiness
    ? String(message.chat.id)
    : String(message.from?.id ?? message.chat.id)

  const attachments = await getMessageAttachments(ctx, message)
  const unsupportedKind = UNSUPPORTED_MESSAGE_KINDS.find(
    (kind) => message[kind],
  )

  const incomingMessage: IncomingMessage = {
    sourceId: String(message.message_id),
    messageType: isOwnerEcho
      ? messageTypes.enum.outgoing
      : messageTypes.enum.incoming,
    text: message.text ?? message.caption,
    contentType: contentTypes.enum.text,
    contentAttributes: unsupportedKind
      ? { type: "unsupported_content", channelContentType: unsupportedKind }
      : undefined,
    attachments,
  }

  const contact: IncomingContact = isOwnerEcho
    ? {
        sourceId: contactId,
        firstName: message.chat.first_name,
        lastName: message.chat.last_name,
        channelConversationId: toTelegramChannelConversationId(
          message.business_connection_id,
        ),
      }
    : {
        sourceId: contactId,
        firstName: message.from?.first_name,
        lastName: message.from?.last_name,
        locale: message.from?.language_code,
        // Replies go back where the contact last wrote: the business account
        // or the bot itself (see `lib/business-route.ts`).
        channelConversationId: toTelegramChannelConversationId(
          message.business_connection_id,
        ),
      }

  // Calculate ref from /start command
  let ref: string | null = null
  if (!isOwnerEcho && message.text?.startsWith("/start")) {
    ref = message.text.split(" ")[1]
  }

  return {
    message: incomingMessage,
    contact,
    postbackAction: null,
    quickReplyAction: null,
    ref,
  }
}

const receiveCallbackQuery = (
  update: TelegramUpdate,
): ReceivedMessageResult => {
  const callbackQuery = update.callback_query
  if (!callbackQuery) {
    throw new TelegramException("Missing callback_query")
  }

  const userId = callbackQuery.from.id
  const chatId = callbackQuery.message?.chat.id ?? userId
  const payload = callbackQuery.data ?? ""

  const incomingMessage: IncomingMessage = {
    sourceId: String(callbackQuery.id),
    messageType: messageTypes.enum.incoming,
    text: payload,
    contentType: contentTypes.enum.text,
    attachments: [],
  }

  const contact: IncomingContact = {
    sourceId: String(chatId),
    firstName: callbackQuery.from.first_name,
    lastName: callbackQuery.from.last_name,
    locale: callbackQuery.from.language_code,
    // A tap on a button the business account sent keeps replies on that
    // account; a tap on one the bot sent moves them back to the bot.
    ...(callbackQuery.message
      ? {
          channelConversationId: toTelegramChannelConversationId(
            callbackQuery.message.business_connection_id,
          ),
        }
      : {}),
  }

  return {
    message: incomingMessage,
    contact,
    postbackAction: payload,
    quickReplyAction: null,
    ref: null,
  }
}

const getMessageAttachments = async (
  ctx: Context<TelegramAuthValue>,
  message: TelegramMessage,
): Promise<IncomingAttachment[]> => {
  const attachments: IncomingAttachment[] = []

  if (message.photo) {
    const largestPhoto = getLargestPhoto(message.photo)
    if (largestPhoto) {
      const attachment = await downloadAndUploadFile(
        ctx,
        largestPhoto.file_id,
        "image/jpeg",
        { width: largestPhoto.width, height: largestPhoto.height },
        undefined,
        "media",
      )
      if (attachment) {
        attachments.push({ ...attachment, isPhotoMessage: true })
      }
    }
  }

  // `animation` comes with `document` set to the same file for backward
  // compatibility, so only one of them is downloaded.
  if (message.animation) {
    const attachment = await downloadAndUploadFile(
      ctx,
      message.animation.file_id,
      message.animation.mime_type ?? "video/mp4",
      undefined,
      "gif",
    )
    if (attachment) {
      attachments.push(attachment)
    }
  } else if (message.document) {
    const attachment = await downloadAndUploadFile(
      ctx,
      message.document.file_id,
      message.document.mime_type ?? "application/octet-stream",
    )
    if (attachment) {
      attachments.push(attachment)
    }
  }

  if (message.sticker) {
    const attachment = await getStickerAttachment(ctx, message.sticker)
    if (attachment) {
      attachments.push(attachment)
    }
  }

  if (message.audio) {
    const attachment = await downloadAndUploadFile(
      ctx,
      message.audio.file_id,
      message.audio.mime_type ?? "audio/mpeg",
    )
    if (attachment) {
      attachments.push(attachment)
    }
  }

  if (message.video) {
    const attachment = await downloadAndUploadFile(
      ctx,
      message.video.file_id,
      message.video.mime_type ?? "video/mp4",
    )
    if (attachment) {
      attachments.push(attachment)
    }
  }

  if (message.voice) {
    const attachment = await downloadAndUploadFile(
      ctx,
      message.voice.file_id,
      message.voice.mime_type ?? "audio/ogg",
    )
    if (attachment) {
      attachments.push(attachment)
    }
  }

  return attachments
}

const getStickerAttachment = (
  ctx: Context<TelegramAuthValue>,
  sticker: TelegramSticker,
): Promise<IncomingAttachment | null> => {
  if (sticker.is_video) {
    return downloadAndUploadFile(
      ctx,
      sticker.file_id,
      "video/webm",
      undefined,
      "gif",
    )
  }
  if (sticker.is_animated) {
    if (!sticker.thumbnail) {
      return Promise.resolve(null)
    }
    return downloadAndUploadFile(ctx, sticker.thumbnail.file_id, "image/webp", {
      width: sticker.thumbnail.width,
      height: sticker.thumbnail.height,
    })
  }
  return downloadAndUploadFile(ctx, sticker.file_id, "image/webp", {
    width: sticker.width,
    height: sticker.height,
  })
}

const downloadAndUploadFile = async (
  ctx: Context<TelegramAuthValue>,
  fileId: string,
  mimeType: string,
  dimensions?: { width: number; height: number },
  fileType: IncomingFileType = guessFileTypeFromMimeType(mimeType),
  // Only a photo message is re-encoded; a document or sticker keeps its bytes.
  profile: ImageOptimizeProfile = "original",
): Promise<IncomingAttachment | null> => {
  try {
    const fileUrl = await getTelegramFileUrl(ctx.auth, fileId)
    if (!fileUrl) {
      return null
    }

    const response = await fetch(fileUrl)
    if (!(response.ok && response.body)) {
      throw new TelegramException(
        `Failed to download attachment (status ${response.status} ${response.statusText}): ${fileUrl}`,
      )
    }

    const stored = await storeIncomingImage({
      uploader: ctx.uploader,
      key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
      bytes: await response.arrayBuffer(),
      mimeType,
      profile,
      acl: "public-read",
    })

    return {
      sourceId: createId(),
      fileType,
      // Telegram's own dimensions stand in when the bytes could not be read.
      ...dimensions,
      ...toStoredMediaFields(stored),
    }
  } catch (error) {
    logger.error(
      { err: error, fileId, mimeType },
      "downloadAndUploadFile error",
    )
    throw error
  }
}

const getLargestPhoto = (
  photos: TelegramPhotoSize[],
): TelegramPhotoSize | undefined =>
  photos.reduce<TelegramPhotoSize | undefined>((largest, photo) => {
    if (!largest) {
      return photo
    }
    return typeof photo.file_size === "number" &&
      typeof largest.file_size === "number" &&
      photo.file_size > largest.file_size
      ? photo
      : largest
  }, undefined)

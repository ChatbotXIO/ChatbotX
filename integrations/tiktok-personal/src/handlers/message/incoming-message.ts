import {
  type Context,
  contentTypes,
  getMediaStoragePrefix,
  type IncomingAttachment,
  type IncomingMessage,
  type MessageHandlers,
  messageTypes,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import type { TikTokImage, TikTokMessage } from "tca-js"
import { encodeConversationRef } from "../../lib/conversation-ref"
import { logger } from "../../lib/logger"
import { ownSendKey } from "../../lib/own-sends"
import { withTiktokApi } from "../../lib/with-api"
import {
  type TiktokPersonalAuthValue,
  type TiktokPersonalMessagePayload,
  tiktokPersonalMessagePayloadSchema,
} from "../../schema"

/** Media larger than this is not copied (TikTok DM photos are far smaller). */
const MAX_MEDIA_BYTES = 25 * 1024 * 1024

/**
 * What the inbox shows for what it cannot copy. The private photo needs the
 * session to decrypt, so there is no public link to keep instead.
 */
const IMAGE_UNAVAILABLE_TEXT = "[Image]"
const STICKER_TEXT = "[Sticker]"
const UNSUPPORTED_TEXT = "[Unsupported TikTok message, open the TikTok app]"

const textMessage = (
  base: Omit<IncomingMessage, "contentType">,
  text: string,
): IncomingMessage => ({ ...base, contentType: contentTypes.enum.text, text })

/**
 * Stores downloaded bytes in our media bucket: TikTok's DM photos are
 * encrypted and its sticker links expire, so the copy is what the inbox keeps.
 */
const storeMedia = async (
  ctx: Context<TiktokPersonalAuthValue>,
  input: {
    sourceId: string
    bytes: Buffer
    mimeType: string
    isSticker: boolean
  },
): Promise<IncomingAttachment | null> => {
  if (!ctx.uploader || input.bytes.length === 0) {
    return null
  }
  if (input.bytes.length > MAX_MEDIA_BYTES) {
    return null
  }
  const stored = await storeIncomingImage({
    uploader: ctx.uploader,
    key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
    bytes: input.bytes,
    mimeType: input.mimeType,
    profile: "media",
    acl: "public-read",
  })
  return {
    sourceId: input.sourceId,
    fileType: "image",
    ...(input.isSticker ? {} : { isPhotoMessage: true }),
    ...toStoredMediaFields(stored),
  }
}

/** The JPEG/PNG/WebP magic bytes; anything else is stored as JPEG. */
const sniffImageType = (bytes: Buffer): string => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    return "image/png"
  }
  if (bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp"
  }
  if (bytes.subarray(0, 3).toString("ascii") === "GIF") {
    return "image/gif"
  }
  return "image/jpeg"
}

/**
 * A message pushed over the socket carries the image's key but no download
 * link: `tca-js` looks the link up in the conversation's history by the
 * message's position, so it gets the whole message back.
 */
const toLibraryMessage = (
  payload: TiktokPersonalMessagePayload,
  image: TikTokImage,
): TikTokMessage =>
  ({
    conversationId: payload.conversationId,
    conversationShortId: payload.conversationShortId,
    serverMessageId: payload.serverMessageId,
    index: payload.index,
    image,
  }) as TikTokMessage

const imageMessage = async (
  ctx: Context<TiktokPersonalAuthValue>,
  base: Omit<IncomingMessage, "contentType">,
  payload: TiktokPersonalMessagePayload,
): Promise<IncomingMessage> => {
  const image = payload.image
  if (!image) {
    return textMessage(base, IMAGE_UNAVAILABLE_TEXT)
  }
  try {
    const bytes = await withTiktokApi(ctx, (api) =>
      api.downloadImage(
        image.url ? image : toLibraryMessage(payload, image),
        "origin",
      ),
    )
    const attachment = await storeMedia(ctx, {
      sourceId: payload.serverMessageId,
      bytes,
      mimeType: sniffImageType(bytes),
      isSticker: false,
    })
    return attachment
      ? {
          ...base,
          contentType: contentTypes.enum.text,
          attachments: [attachment],
        }
      : textMessage(base, IMAGE_UNAVAILABLE_TEXT)
  } catch (error) {
    logger.warn({ err: error }, "TikTok personal image copy failed")
    return textMessage(base, IMAGE_UNAVAILABLE_TEXT)
  }
}

const stickerMessage = async (
  ctx: Context<TiktokPersonalAuthValue>,
  base: Omit<IncomingMessage, "contentType">,
  payload: TiktokPersonalMessagePayload,
): Promise<IncomingMessage> => {
  const sticker = payload.sticker
  if (!sticker?.url) {
    return textMessage(base, STICKER_TEXT)
  }
  try {
    const { data, type } = await withTiktokApi(ctx, (api) =>
      api.downloadSticker({ url: sticker.url }),
    )
    const attachment = await storeMedia(ctx, {
      sourceId: payload.serverMessageId,
      bytes: data,
      mimeType: type.startsWith("image/") ? type : sniffImageType(data),
      isSticker: true,
    })
    return attachment
      ? {
          ...base,
          contentType: contentTypes.enum.text,
          attachments: [attachment],
        }
      : textMessage(base, STICKER_TEXT)
  } catch (error) {
    logger.warn({ err: error }, "TikTok personal sticker copy failed")
    return textMessage(base, STICKER_TEXT)
  }
}

/** A shared video: TikTok's content JSON carries the video's id or link. */
const videoShareText = (content: unknown): string => {
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>
    const itemId = record.itemId ?? record.item_id
    if (typeof itemId === "string" || typeof itemId === "number") {
      return `https://www.tiktok.com/video/${itemId}`
    }
  }
  return "[TikTok video]"
}

export const toIncomingMessage = (
  ctx: Context<TiktokPersonalAuthValue>,
  payload: TiktokPersonalMessagePayload,
): Promise<IncomingMessage> | IncomingMessage => {
  const base: Omit<IncomingMessage, "contentType"> = {
    sourceId: messageSourceId(payload),
    messageType: payload.fromSelf
      ? messageTypes.enum.outgoing
      : messageTypes.enum.incoming,
    attachments: [],
  }
  switch (payload.messageKind) {
    case "text":
      return textMessage(base, payload.text ?? "")
    case "image":
      return imageMessage(ctx, base, payload)
    case "sticker":
      return stickerMessage(ctx, base, payload)
    case "video":
      return textMessage(base, videoShareText(payload.content))
    default:
      return textMessage(base, UNSUPPORTED_TEXT)
  }
}

/**
 * A message's id in ChatbotX: TikTok's client message id when it has one.
 * A send records that id (TikTok returns no server id), so the echo of our
 * own send lands on the stored message instead of a copy of it.
 */
export const messageSourceId = (
  payload: TiktokPersonalMessagePayload,
): string => payload.clientMessageId || payload.serverMessageId

/**
 * The echo of a message ChatbotX sent itself: already stored with this id,
 * so it is dropped before its media is fetched again. A Redis failure counts
 * as "not ours"; the stored id still deduplicates it.
 */
const isOwnSendEcho = async (
  ctx: Context<TiktokPersonalAuthValue>,
  clientMessageId: string | null | undefined,
): Promise<boolean> => {
  if (!clientMessageId) {
    return false
  }
  try {
    return (await ctx.ephemeral?.take(ownSendKey(clientMessageId))) != null
  } catch {
    return false
  }
}

export const receiveMessage: MessageHandlers<TiktokPersonalAuthValue>["receiveMessage"] =
  async ({ ctx, data }) => {
    const parsed = tiktokPersonalMessagePayloadSchema.safeParse(data.payload)
    if (!parsed.success) {
      logger.warn(
        { issues: parsed.error.issues },
        "Dropping a TikTok personal message with an unexpected payload",
      )
      return null
    }
    const payload = parsed.data
    if (
      payload.fromSelf &&
      (await isOwnSendEcho(ctx, payload.clientMessageId))
    ) {
      return null
    }
    const message = await toIncomingMessage(ctx, payload)
    return {
      message,
      contact: {
        sourceId: payload.peerId,
        channelConversationId: encodeConversationRef(payload),
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      occurredAt: payload.createdAt ? new Date(payload.createdAt) : null,
    }
  }

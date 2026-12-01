import {
  baseContentType,
  guardedGet,
  readCapped,
} from "@chatbotx.io/business/net/guarded-get"
import {
  type Context,
  contentTypes,
  EXTENSION_MIME_TYPES,
  getMediaStoragePrefix,
  type IncomingAttachment,
  type IncomingFileType,
  type IncomingMessage,
  type MessageHandlers,
  messageTypes,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import { logger } from "../../lib/logger"
import { ownSendKey } from "../../lib/own-sends"
import {
  type ZaloPersonalAuthValue,
  type ZaloPersonalMessagePayload,
  zaloPersonalMessagePayloadSchema,
} from "../../schema"

/** Media larger than this is kept as a link to Zalo's CDN, not copied. */
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000

type AttachmentContent = {
  title?: string
  description?: string
  href?: string
  thumb?: string
  params?: Record<string, unknown>
}

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined

const asNumber = (value: unknown): number | undefined => {
  const parsed = typeof value === "string" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? parsed
    : undefined
}

/**
 * Zalo sends `params` as a JSON string inside the JSON content. A broken one
 * only loses the extras (size, file extension), never the message.
 */
const parseParams = (raw: unknown): Record<string, unknown> => {
  if (raw && typeof raw === "object") {
    return raw as Record<string, unknown>
  }
  if (typeof raw !== "string" || raw === "") {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export const readAttachmentContent = (
  content: ZaloPersonalMessagePayload["content"],
): AttachmentContent => {
  if (!content || typeof content === "string") {
    return {}
  }
  return {
    title: asString(content.title),
    description: asString(content.description),
    href: asString(content.href),
    thumb: asString(content.thumb),
    params: parseParams(content.params),
  }
}

const isHttpsUrl = (value: string | undefined): value is string => {
  if (!value) {
    return false
  }
  try {
    return new URL(value).protocol === "https:"
  } catch {
    return false
  }
}

const extensionOf = (name: string | undefined): string | undefined =>
  name?.split(".").pop()?.toLowerCase()

const DEFAULT_MIME: Record<IncomingFileType, string> = {
  image: "image/jpeg",
  gif: "image/gif",
  video: "video/mp4",
  audio: "audio/mp4",
  file: "application/octet-stream",
}

const MAX_REDIRECTS = 3

/**
 * Types a browser would run (HTML, SVG, XML, scripts) are never stored as
 * such: the copy is public on our media domain.
 */
const ACTIVE_CONTENT_TYPE =
  /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/xml|text\/xml|text\/javascript|application\/javascript)$/

const toStoredMimeType = (remote: string, fallback: string): string => {
  const mimeType =
    remote === "" || remote === "application/octet-stream" ? fallback : remote
  return ACTIVE_CONTENT_TYPE.test(mimeType)
    ? "application/octet-stream"
    : mimeType
}

/**
 * The URL comes from the message, which the sender controls, so the download
 * goes through the SSRF-vetted GET: no private addresses, every redirect
 * re-checked. `null` when it cannot be downloaded or is too large.
 */
const downloadIncomingMedia = async (
  url: string,
): Promise<{ bytes: Buffer; contentType: string } | null> => {
  const { response } = await guardedGet({
    start: url,
    headers: { accept: "*/*" },
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    fail: (failure) => new Error(`Zalo media download refused: ${failure}`),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const bytes = await readCapped(
    response,
    MAX_DOWNLOAD_BYTES,
    () => new Error("Zalo media is too large to copy"),
  )
  if (bytes.length === 0) {
    return null
  }
  return {
    bytes,
    contentType: baseContentType(response.headers.get("content-type")),
  }
}

/**
 * Copies Zalo media into our storage. Zalo's CDN links are public but expire,
 * so the copy is what the inbox keeps; if it cannot be made (too large, Zalo
 * slow), the message still lands with the CDN link instead of being lost.
 */
const toAttachment = async (
  ctx: Context<ZaloPersonalAuthValue>,
  input: {
    sourceId: string
    url: string
    fileType: IncomingFileType
    name?: string
    size?: number
    width?: number
    height?: number
  },
): Promise<IncomingAttachment> => {
  const extension =
    extensionOf(input.name) ?? extensionOf(new URL(input.url).pathname)
  const fallbackMime =
    (extension ? EXTENSION_MIME_TYPES[extension] : undefined) ??
    DEFAULT_MIME[input.fileType]
  const linked: IncomingAttachment = {
    sourceId: input.sourceId,
    fileType: input.fileType,
    mimeType: fallbackMime,
    originPath: input.url,
    url: input.url,
    size: input.size ?? 0,
    ...(input.width && input.height
      ? { width: input.width, height: input.height }
      : {}),
    ...(input.name ? { name: input.name } : {}),
  }
  if (!ctx.uploader || (input.size ?? 0) > MAX_DOWNLOAD_BYTES) {
    return linked
  }
  try {
    const fetched = await downloadIncomingMedia(input.url)
    if (!fetched) {
      return linked
    }
    // Zalo's CDN often answers `application/octet-stream`; the type from the
    // message kind is more useful then.
    const mimeType = toStoredMimeType(fetched.contentType, fallbackMime)
    const isPhoto = input.fileType === "image"
    const stored = await storeIncomingImage({
      uploader: ctx.uploader,
      key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
      bytes: fetched.bytes,
      mimeType,
      profile: isPhoto ? "media" : "original",
      acl: "public-read",
    })
    return {
      sourceId: input.sourceId,
      fileType: input.fileType,
      ...(input.name ? { name: input.name } : {}),
      ...(isPhoto ? { isPhotoMessage: true } : {}),
      ...toStoredMediaFields(stored),
    }
  } catch (error) {
    logger.warn(
      { err: error, fileType: input.fileType },
      "Zalo personal media copy failed; keeping the Zalo link",
    )
    return linked
  }
}

const textMessage = (
  base: Omit<IncomingMessage, "contentType">,
  text: string,
): IncomingMessage => ({ ...base, contentType: contentTypes.enum.text, text })

const mediaMessage = async (
  ctx: Context<ZaloPersonalAuthValue>,
  base: Omit<IncomingMessage, "contentType">,
  payload: ZaloPersonalMessagePayload,
  fileType: IncomingFileType,
): Promise<IncomingMessage> => {
  const content = readAttachmentContent(payload.content)
  const params = content.params ?? {}
  // Photos carry an HD link in `params.hd`; `href` is the normal size.
  const url = [asString(params.hd), content.href].find(isHttpsUrl)
  if (!url) {
    return textMessage(base, `[${payload.msgType}]`)
  }
  const name =
    fileType === "file"
      ? (content.title ?? `file.${asString(params.fileExt) ?? "bin"}`)
      : undefined
  const attachment = await toAttachment(ctx, {
    sourceId: payload.msgId,
    url,
    fileType,
    name,
    size: asNumber(params.fileSize),
    width: asNumber(params.width),
    height: asNumber(params.height),
  })
  // A photo caption arrives as the attachment's title or description.
  const caption =
    fileType === "image" || fileType === "video"
      ? (content.title ?? content.description)
      : undefined
  return {
    ...base,
    contentType: contentTypes.enum.text,
    ...(caption ? { text: caption } : {}),
    attachments: [attachment],
  }
}

const locationMessage = (
  base: Omit<IncomingMessage, "contentType">,
  payload: ZaloPersonalMessagePayload,
): IncomingMessage => {
  const content = readAttachmentContent(payload.content)
  const params = content.params ?? {}
  const latitude = asNumber(params.latitude ?? params.lat)
  const longitude = asNumber(params.longitude ?? params.long ?? params.lng)
  const label = content.title ?? content.description ?? ""
  if (latitude === undefined || longitude === undefined) {
    return textMessage(base, label || "[location]")
  }
  return {
    ...base,
    contentType: contentTypes.enum.location,
    text: `${label} (${latitude},${longitude})`.trim(),
    contentAttributes: {
      latitude: String(latitude),
      longitude: String(longitude),
    },
  }
}

const linkMessage = (
  base: Omit<IncomingMessage, "contentType">,
  payload: ZaloPersonalMessagePayload,
): IncomingMessage => {
  const content = readAttachmentContent(payload.content)
  const parts = [content.title, content.description, content.href].filter(
    (part): part is string => Boolean(part),
  )
  return textMessage(
    base,
    parts.length > 0 ? [...new Set(parts)].join("\n") : `[${payload.msgType}]`,
  )
}

export const toIncomingMessage = (
  ctx: Context<ZaloPersonalAuthValue>,
  payload: ZaloPersonalMessagePayload,
): Promise<IncomingMessage> | IncomingMessage => {
  const base: Omit<IncomingMessage, "contentType"> = {
    sourceId: payload.msgId,
    messageType: payload.fromSelf
      ? messageTypes.enum.outgoing
      : messageTypes.enum.incoming,
    attachments: [],
  }
  switch (payload.msgType) {
    case "webchat":
      return textMessage(
        base,
        typeof payload.content === "string"
          ? payload.content
          : (readAttachmentContent(payload.content).title ?? ""),
      )
    case "chat.photo":
      return mediaMessage(ctx, base, payload, "image")
    case "chat.gif":
      return mediaMessage(ctx, base, payload, "gif")
    case "chat.video.msg":
      return mediaMessage(ctx, base, payload, "video")
    case "chat.voice":
      return mediaMessage(ctx, base, payload, "audio")
    case "share.file":
      return mediaMessage(ctx, base, payload, "file")
    case "chat.doodle":
      return mediaMessage(ctx, base, payload, "image")
    case "chat.sticker":
      return textMessage(base, "[sticker]")
    case "chat.location.new":
      return locationMessage(base, payload)
    case "chat.link":
    case "chat.recommended":
      return linkMessage(base, payload)
    default:
      return typeof payload.content === "string" && payload.content
        ? textMessage(base, payload.content)
        : linkMessage(base, payload)
  }
}

/**
 * The echo of a message ChatbotX sent itself (`rememberOwnSends`): already
 * stored with this id, so it is dropped before its media is fetched again.
 * A Redis failure counts as "not ours"; the stored id still deduplicates it.
 */
const isOwnSendEcho = async (
  ctx: Context<ZaloPersonalAuthValue>,
  msgId: string,
): Promise<boolean> => {
  try {
    return (await ctx.ephemeral?.take(ownSendKey(msgId))) != null
  } catch {
    return false
  }
}

export const receiveMessage: MessageHandlers<ZaloPersonalAuthValue>["receiveMessage"] =
  async ({ ctx, data }) => {
    const parsed = zaloPersonalMessagePayloadSchema.safeParse(data.payload)
    if (!parsed.success) {
      logger.warn(
        { issues: parsed.error.issues },
        "Dropping a Zalo personal message with an unexpected payload",
      )
      return null
    }
    const payload = parsed.data
    if (payload.fromSelf && (await isOwnSendEcho(ctx, payload.msgId))) {
      return null
    }
    const message = await toIncomingMessage(ctx, payload)
    return {
      message,
      contact: {
        sourceId: payload.threadId,
        // The sender name of the owner's own message is the owner's, not the
        // contact's; the profile lookup fills the contact's name then.
        ...(!payload.fromSelf && payload.senderName
          ? { firstName: payload.senderName }
          : {}),
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      occurredAt: payload.ts ? new Date(payload.ts) : null,
    }
  }

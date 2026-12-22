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
import { isJxlUrl, toJpgUrl } from "../../lib/media-url"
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

type DownloadedMedia = { bytes: Buffer; contentType: string }

/** Statuses meaning Zalo no longer has the file: its CDN expires old media. */
const GONE_STATUSES = new Set([404, 410])

/**
 * The URL comes from the message, which the sender controls, so the download
 * goes through the SSRF-vetted GET: no private addresses, every redirect
 * re-checked. `media` is `null` when it cannot be downloaded or is empty.
 */
const downloadIncomingMedia = async (
  url: string,
): Promise<{ media: DownloadedMedia | null; status: number }> => {
  const { response } = await guardedGet({
    start: url,
    headers: { accept: "*/*" },
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    fail: (failure) => new Error(`Zalo media download refused: ${failure}`),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { media: null, status: response.status }
  }
  const bytes = await readCapped(
    response,
    MAX_DOWNLOAD_BYTES,
    () => new Error("Zalo media is too large to copy"),
  )
  if (bytes.length === 0) {
    return { media: null, status: response.status }
  }
  return {
    media: {
      bytes,
      contentType: baseContentType(response.headers.get("content-type")),
    },
    status: response.status,
  }
}

/**
 * The first candidate that downloads, preferring one a browser can show: a
 * JPEG XL file is kept only when nothing else answers. `gone` when Zalo
 * answered "not found" for every candidate.
 */
const downloadFirst = async (
  urls: string[],
): Promise<{ media: DownloadedMedia | null; gone: boolean }> => {
  let jxlFallback: DownloadedMedia | null = null
  let gone = urls.length > 0
  for (const url of urls) {
    const { media, status } = await downloadIncomingMedia(url)
    gone &&= !media && GONE_STATUSES.has(status)
    if (!media) {
      continue
    }
    const isJxl = media.contentType === "image/jxl" || isJxlUrl(url)
    if (!isJxl) {
      return { media, gone: false }
    }
    jxlFallback ??= media
  }
  return { media: jxlFallback, gone }
}

/**
 * Copies Zalo media into our storage. Zalo's CDN links are public but expire,
 * so the copy is what the inbox keeps; if it cannot be made (too large, Zalo
 * slow), the message still lands with the CDN link instead of being lost.
 * `null` when Zalo no longer has the file at all (an old message).
 */

const toAttachment = async (
  ctx: Context<ZaloPersonalAuthValue>,
  input: {
    sourceId: string
    /** Links to try, best first; the first one is kept if none downloads. */
    urls: string[]
    fileType: IncomingFileType
    name?: string
    size?: number
    width?: number
    height?: number
  },
): Promise<IncomingAttachment | null> => {
  const url = input.urls[0] as string
  const extension =
    extensionOf(input.name) ?? extensionOf(new URL(url).pathname)
  const fallbackMime =
    (extension ? EXTENSION_MIME_TYPES[extension] : undefined) ??
    DEFAULT_MIME[input.fileType]
  const linked: IncomingAttachment = {
    sourceId: input.sourceId,
    fileType: input.fileType,
    mimeType: fallbackMime,
    originPath: url,
    url,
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
    const { media: fetched, gone } = await downloadFirst(input.urls)
    if (!fetched) {
      return gone ? null : linked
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

/**
 * What the inbox shows for media Zalo has already deleted (its CDN keeps old
 * photos and files a few weeks; old message sync reaches further back). The
 * channel only exists in Vietnam, so the notice is Vietnamese, like Zalo's.
 */
const EXPIRED_MEDIA_TEXT: Record<IncomingFileType, string> = {
  image: "[Ảnh đã hết hạn trên Zalo]",
  gif: "[Ảnh đã hết hạn trên Zalo]",
  video: "[Video đã hết hạn trên Zalo]",
  audio: "[Tin nhắn thoại đã hết hạn trên Zalo]",
  file: "[Tệp đã hết hạn trên Zalo]",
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
  // Photos carry an HD link in `params.hd` (or `rawUrl`); `href` is the
  // normal size and `thumb` a small copy, the last resort for an old photo.
  // JPEG XL links go JPEG first (see `lib/media-url.ts`).
  const links = [
    asString(params.hd),
    asString(params.rawUrl),
    content.href,
    ...(fileType === "image" ? [content.thumb] : []),
  ].filter(isHttpsUrl)
  const urls = [...new Set([...links.map(toJpgUrl), ...links])]
  if (urls.length === 0) {
    return textMessage(base, `[${payload.msgType}]`)
  }
  const name =
    fileType === "file"
      ? (content.title ?? `file.${asString(params.fileExt) ?? "bin"}`)
      : undefined
  const attachment = await toAttachment(ctx, {
    sourceId: payload.msgId,
    urls,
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
  if (!attachment) {
    const notice = EXPIRED_MEDIA_TEXT[fileType]
    return textMessage(base, caption ? `${notice}\n${caption}` : notice)
  }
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

/** Shown for message kinds Zalo only renders in its own app (cards, …). */
const UNSUPPORTED_MESSAGE_TEXT =
  "Tin nhắn không hỗ trợ, vui lòng mở Zalo app để xem"

/** Zalo cards (`chat.webcontent`): no text ChatbotX can show. */
const UNSUPPORTED_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "chat.webcontent",
  "chat.webcontent.v2",
])

/**
 * Zalo's internal action names that ride in a message's title or
 * description (a call log carries `sendBubbleMessage` next to "Cuộc gọi"):
 * never text a person wrote.
 */
const INTERNAL_PARTS: ReadonlySet<string> = new Set(["sendBubbleMessage"])

const linkMessage = (
  base: Omit<IncomingMessage, "contentType">,
  payload: ZaloPersonalMessagePayload,
): IncomingMessage => {
  const content = readAttachmentContent(payload.content)
  const parts = [content.title, content.description, content.href].filter(
    (part): part is string =>
      typeof part === "string" &&
      part !== "" &&
      !INTERNAL_PARTS.has(part.trim()),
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
  if (UNSUPPORTED_MESSAGE_TYPES.has(payload.msgType)) {
    return textMessage(base, UNSUPPORTED_MESSAGE_TEXT)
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
          ? {
              firstName: payload.senderName,
              displayName: payload.senderName,
            }
          : {}),
      },
      postbackAction: null,
      quickReplyAction: null,
      ref: null,
      occurredAt: payload.ts ? new Date(payload.ts) : null,
    }
  }

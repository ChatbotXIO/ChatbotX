import type { ChannelType } from "./channel"
import { MAX_UPLOAD_FILE_BYTES } from "./file-upload-limit"
import { INBOX_IMAGE_SUPPORT, type InboxReplyKind } from "./inbox-image-support"
import { isSvgContentType } from "./safe-content-type"

/**
 * What each channel takes as an Inbox attachment: which kinds, how large, in
 * which formats, and how one composed message is split into deliveries. A file
 * outside these limits is refused, never shrunk or converted. The composer and
 * `messageService.createOutgoing` read this table, so they always agree.
 */

/** Most attachments one message can carry. */
export const INBOX_MAX_ATTACHMENTS = 10

export type InboxAttachmentKind = "image" | "video" | "audio" | "file"

/** The part of an attachment the rules look at. */
export type InboxAttachmentMeta = {
  name: string
  mimeType: string
  size: number
}

type KindRule = {
  maxBytes: number
  /** Lowercase extensions a file (document) must have. Absent: any. */
  extensions?: readonly string[]
  /** Image MIME types the channel takes. Absent: any image. */
  imageTypes?: readonly string[]
  /** A GIF is taken, up to this size, even when `imageTypes` leaves it out. */
  gifMaxBytes?: number
}

/**
 * How a channel delivers a message's images:
 * - `together`: every image in one delivery, ahead of the other files;
 * - `consecutive`: neighbouring images share a delivery, files keep their order;
 * - `separate`: one delivery per file, in order.
 */
type ImageGrouping = "together" | "consecutive" | "separate"

type SplitRule = {
  images: ImageGrouping
  /** Text with exactly one image goes out as that image's caption. */
  captionsSingleImage?: boolean
  /** Most deliveries one message may need. */
  maxParts?: number
}

type ChannelAttachmentRule = {
  kinds: Partial<Record<InboxAttachmentKind, KindRule>>
  /** Absent: the channel takes text and files in one delivery. */
  split?: SplitRule
}

/** Vendors write limits in MB; read as decimal to keep a margin. */
const MB = 1_000_000

const MIB = 1024 * 1024

/**
 * A size limit as the member reads it, in the unit it was written in: the
 * vendors' decimal MB ("1 MB"), or the File Manager's 50 MiB, which is also
 * called 50 MB. The composer and the API wording both use it.
 */
export const formatInboxLimit = (bytes: number): string => {
  const unit = bytes % MB !== 0 && bytes % MIB === 0 ? MIB : MB
  return `${Number((bytes / unit).toFixed(1))} MB`
}

const JPEG = "image/jpeg"
const PNG = "image/png"
const GIF = "image/gif"

const ANY_SIZE: KindRule = { maxBytes: MAX_UPLOAD_FILE_BYTES }
const upTo = (
  megabytes: number,
  options: Omit<KindRule, "maxBytes"> = {},
): KindRule => ({ maxBytes: megabytes * MB, ...options })

const ANY_FILE: ChannelAttachmentRule = {
  kinds: {
    image: ANY_SIZE,
    video: ANY_SIZE,
    audio: ANY_SIZE,
    file: ANY_SIZE,
  },
}
const NO_FILES: ChannelAttachmentRule = { kinds: {} }

const CHANNEL_RULES: Record<ChannelType, ChannelAttachmentRule> = {
  // 25 MB per attachment.
  // https://developers.facebook.com/docs/messenger-platform/reference/send-api/
  messenger: {
    kinds: {
      image: upTo(25),
      video: upTo(25),
      audio: upTo(25),
      file: upTo(25),
    },
    split: { images: "together" },
  },
  // PNG, JPEG and GIF up to 8 MB; PDF is the only document.
  // https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/send-message
  instagram: {
    kinds: {
      image: upTo(8, { imageTypes: [PNG, JPEG, GIF] }),
      video: upTo(25),
      audio: upTo(25),
      file: upTo(25, { extensions: ["pdf"] }),
    },
    split: { images: "together" },
  },
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
  whatsapp: {
    kinds: {
      image: upTo(5, { imageTypes: [JPEG, PNG] }),
      video: upTo(16),
      audio: upTo(16),
      file: ANY_SIZE,
    },
    split: { images: "separate" },
  },
  // Files are sent by URL: 5 MB for photos, 20 MB for the rest, and "in
  // sendDocument, sending by URL will currently only work for .PDF and .ZIP
  // files" (checked on the page below on 2026-12-17).
  // https://core.telegram.org/bots/api#sending-files
  telegram: {
    kinds: {
      image: upTo(5),
      video: upTo(20),
      audio: upTo(20),
      file: upTo(20, { extensions: ["pdf", "zip"] }),
    },
    split: { images: "together", captionsSingleImage: true },
  },
  // Images only, and 10 messages in the 48 hours after each customer message.
  // https://business-api.tiktok.com/portal/docs/upload-an-image/v1.3
  // https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3
  tiktok: {
    kinds: { image: upTo(3, { imageTypes: [JPEG, PNG] }) },
    split: { images: "separate", maxParts: 10 },
  },
  // TikTok Web DMs carry photos only, one per message; the integration
  // downloads each itself, 25 MB at most.
  tiktokPersonal: {
    kinds: { image: upTo(25, { imageTypes: [JPEG, PNG] }) },
    split: { images: "separate" },
  },
  // One image per message: 1 MB JPEG or PNG, or a GIF up to 5 MB (its own
  // upload). Documents are PDF, DOC, DOCX or CSV up to 5 MB.
  // https://developers.zalo.me/docs/official-account/tin-nhan/quan-ly-tin-nhan/upload-file
  zalo: {
    kinds: {
      image: upTo(1, { imageTypes: [JPEG, PNG], gifMaxBytes: 5 * MB }),
      file: upTo(5, { extensions: ["pdf", "doc", "docx", "csv"] }),
    },
    split: { images: "separate" },
  },
  // The integration downloads each file itself, 25 MB at most.
  zaloPersonal: {
    kinds: {
      image: upTo(25),
      video: upTo(25),
      audio: upTo(25),
      file: upTo(25),
    },
    split: { images: "consecutive" },
  },
  // Up to five items share one request, its handler converts images itself
  // (so its limit is the decoder's, not LINE's), and extra requests use up the
  // monthly push quota.
  line: {
    kinds: {
      image: upTo(40),
      video: ANY_SIZE,
      audio: ANY_SIZE,
      file: ANY_SIZE,
    },
  },
  webchat: ANY_FILE,
  api: ANY_FILE,
  omnichannel: ANY_FILE,
  smtp: ANY_FILE,
  threads: NO_FILES,
  voice: NO_FILES,
  sms: NO_FILES,
}

export function inboxAttachmentKind(mimeType: string): InboxAttachmentKind {
  // Stored, and so sent, as a plain file.
  if (isSvgContentType(mimeType)) {
    return "file"
  }
  const prefix = mimeType.split("/")[0]
  return prefix === "image" || prefix === "video" || prefix === "audio"
    ? prefix
    : "file"
}

const extensionOf = (name: string): string =>
  name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : ""

/** `image/jpg`, which some clients send, is JPEG. */
const imageType = (file: Pick<InboxAttachmentMeta, "mimeType">): string =>
  file.mimeType === "image/jpg" ? JPEG : file.mimeType

/** The formats a rule names, for the refusal; `undefined` when it takes any. */
const acceptedFormats = (rule: KindRule): readonly string[] | undefined => {
  const imageFormats = rule.imageTypes?.map(
    (type) => type.split("/")[1] ?? type,
  )
  return (
    rule.extensions ??
    (rule.gifMaxBytes ? [...(imageFormats ?? []), "gif"] : imageFormats)
  )
}

type Target = { channel: ChannelType; kind: InboxReplyKind }

/** The kinds a reply of this sort can carry. */
const kindsFor = ({
  channel,
  kind,
}: Target): ChannelAttachmentRule["kinds"] => {
  if (INBOX_IMAGE_SUPPORT[channel][kind] === 0) {
    return {}
  }
  const { kinds } = CHANNEL_RULES[channel]
  // A public comment reply carries a picture or nothing.
  return kind === "comment" ? { image: kinds.image } : kinds
}

const maxAttachmentsFor = (target: Target): number =>
  target.kind === "comment"
    ? INBOX_IMAGE_SUPPORT[target.channel][target.kind]
    : INBOX_MAX_ATTACHMENTS

export type InboxAttachmentRefusal =
  | { reason: "attachmentsNotSupported" }
  | { reason: "kindNotSupported"; fileName: string }
  | {
      reason: "formatNotSupported"
      fileName: string
      /** Formats the channel takes, as file extensions ("jpeg", "pdf"). */
      formats: readonly string[]
    }
  | { reason: "fileTooLarge"; fileName: string; maxBytes: number }
  | { reason: "tooManyAttachments"; max: number }
  | { reason: "tooManyMessages"; max: number }
  | { reason: "singleMessageOnly" }

/** Why this one file cannot go out here, or `null`. */
export function checkInboxAttachment(
  target: Target,
  file: InboxAttachmentMeta,
): InboxAttachmentRefusal | null {
  const kinds = kindsFor(target)
  if (Object.keys(kinds).length === 0) {
    return { reason: "attachmentsNotSupported" }
  }
  const kind = inboxAttachmentKind(file.mimeType)
  const rule = kinds[kind]
  if (!rule) {
    return { reason: "kindNotSupported", fileName: file.name }
  }
  const isGifTaken = file.mimeType === GIF && rule.gifMaxBytes !== undefined
  const formats = acceptedFormats(rule)
  const isFormatTaken =
    kind === "image"
      ? isGifTaken ||
        !rule.imageTypes ||
        rule.imageTypes.includes(imageType(file))
      : !rule.extensions || rule.extensions.includes(extensionOf(file.name))
  if (!isFormatTaken && formats) {
    return { reason: "formatNotSupported", fileName: file.name, formats }
  }
  const maxBytes = isGifTaken
    ? (rule.gifMaxBytes ?? rule.maxBytes)
    : rule.maxBytes
  if (file.size > maxBytes) {
    return { reason: "fileTooLarge", fileName: file.name, maxBytes }
  }
  return null
}

export type InboxMessagePart<TAttachment> = {
  text?: string
  attachments: TAttachment[]
}

const isImage = (file: Pick<InboxAttachmentMeta, "mimeType">): boolean =>
  inboxAttachmentKind(file.mimeType) === "image"

/** A GIF is never put in an album: it would lose its animation. */
const joinsAlbum = (file: Pick<InboxAttachmentMeta, "mimeType">): boolean =>
  isImage(file) && file.mimeType !== GIF

const groupFiles = <T extends Pick<InboxAttachmentMeta, "mimeType">>(
  files: readonly T[],
  grouping: ImageGrouping,
): T[][] => {
  if (grouping === "separate") {
    return files.map((file) => [file])
  }
  if (grouping === "together") {
    const images = files.filter(isImage)
    const others = files.filter((file) => !isImage(file))
    return [
      ...(images.length > 0 ? [images] : []),
      ...others.map((file) => [file]),
    ]
  }
  const groups: T[][] = []
  for (const file of files) {
    const last = groups.at(-1)
    if (last && joinsAlbum(file) && last.every(joinsAlbum)) {
      last.push(file)
    } else {
      groups.push([file])
    }
  }
  return groups
}

/**
 * One composed message as the deliveries its channel makes for it, in the order
 * the channel's handler sends them. Sent as one message per part, a failure
 * (and its Resend) concerns only the part that failed. Always at least one part.
 */
export function splitInboxMessage<
  T extends Pick<InboxAttachmentMeta, "mimeType">,
>(channel: ChannelType, message: InboxMessagePart<T>): InboxMessagePart<T>[] {
  const { split } = CHANNEL_RULES[channel]
  const { text, attachments } = message
  if (!split || attachments.length === 0) {
    return [message]
  }
  const groups = groupFiles(attachments, split.images)
  const [firstGroup = [], ...otherGroups] = groups
  const isCaption =
    split.captionsSingleImage === true &&
    attachments.filter(isImage).length === 1
  if (!text || isCaption) {
    return [
      { ...(text && { text }), attachments: firstGroup },
      ...otherGroups.map((files) => ({ attachments: files })),
    ]
  }
  return [
    { text, attachments: [] },
    ...groups.map((files) => ({ attachments: files })),
  ]
}

/** Why this message cannot go out here as composed, or `null`. */
export function checkInboxMessageAttachments(
  target: Target,
  message: InboxMessagePart<InboxAttachmentMeta>,
): InboxAttachmentRefusal | null {
  for (const file of message.attachments) {
    const refusal = checkInboxAttachment(target, file)
    if (refusal) {
      return refusal
    }
  }
  const max = maxAttachmentsFor(target)
  if (message.attachments.length > max) {
    return { reason: "tooManyAttachments", max }
  }
  if (target.kind === "comment") {
    return null
  }
  const parts = splitInboxMessage(target.channel, message).length
  // Meta accepts a single private reply per comment.
  if (target.kind === "privateReply" && parts > 1) {
    return { reason: "singleMessageOnly" }
  }
  const maxParts = CHANNEL_RULES[target.channel].split?.maxParts
  return maxParts !== undefined && parts > maxParts
    ? { reason: "tooManyMessages", max: maxParts }
    : null
}

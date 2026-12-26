import type { TikTokMessage } from "tca-js"
import { peerFromConversationId } from "../lib/conversation-ref"
import type { TiktokPersonalMessagePayload } from "../schema"

const HANDLED_KINDS = new Set<TiktokPersonalMessagePayload["messageKind"]>([
  "text",
  "image",
  "sticker",
  "video",
  "other",
])

/** TikTok's hidden message types (read receipts, notices) start here. */
const HIDDEN_TYPE_FLOOR = 50_000

/**
 * Content keys of TikTok's hidden notices about another message (its status
 * changed, it was read): they point at that message and show nothing.
 */
const MESSAGE_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  "conversation_id",
  "conversation_type",
  "server_message_id",
])

/**
 * A message of a type the library does not know that has nothing a person
 * could read: an empty or bare string body (TikTok's `"placeholder"`), or one
 * that only points at another message. TikTok shows none of these, and its
 * own history leaves them out; anything else stays "unsupported".
 */
const isHiddenNotice = (message: TikTokMessage): boolean => {
  if (message.type >= HIDDEN_TYPE_FLOOR) {
    return true
  }
  const content = message.content
  if (content == null || typeof content === "string") {
    return true
  }
  if (typeof content !== "object" || Array.isArray(content)) {
    return false
  }
  const keys = Object.keys(content)
  return keys.every((key) => MESSAGE_REFERENCE_KEYS.has(key))
}

/** Why a listener message is not turned into a payload. */
export type TiktokMessageDropReason =
  | "system"
  | "command"
  | "hidden"
  | "missingIds"
  | "notOneToOne"
  | "senderNotPeer"

export type TiktokPersonalMessageRead =
  | { payload: TiktokPersonalMessagePayload }
  | { dropped: TiktokMessageDropReason }

/**
 * Reads a listener message into the job payload, or says why the channel
 * does not handle it: system notices, hidden commands, and anything it
 * cannot place in a 1:1 conversation (group chats).
 */
export const readTiktokPersonalMessage = (
  message: TikTokMessage,
  ownUserId: string,
): TiktokPersonalMessageRead => {
  if (message.kind === "system" || message.kind === "command") {
    return { dropped: message.kind }
  }
  const kind = HANDLED_KINDS.has(message.kind) ? message.kind : "other"
  if (kind === "other" && isHiddenNotice(message)) {
    return { dropped: "hidden" }
  }
  if (
    !(
      message.serverMessageId &&
      message.conversationId &&
      message.conversationShortId &&
      message.index
    )
  ) {
    return { dropped: "missingIds" }
  }
  // Both directions must sit in a 1:1 conversation between the owner and one
  // peer; an incoming message must also come from that peer. Anything else
  // (a group chat) would merge into the peer's DM and repoint its replies.
  const peerId = peerFromConversationId(message.conversationId, ownUserId)
  if (!peerId || peerId === ownUserId) {
    return { dropped: "notOneToOne" }
  }
  if (!message.isSelf && String(message.senderId) !== peerId) {
    return { dropped: "senderNotPeer" }
  }
  return { payload: toPayload(message, kind, peerId) }
}

/** The job payload of a listener message, or `null` when it is not handled. */
export const toTiktokPersonalPayload = (
  message: TikTokMessage,
  ownUserId: string,
): TiktokPersonalMessagePayload | null => {
  const read = readTiktokPersonalMessage(message, ownUserId)
  return "payload" in read ? read.payload : null
}

const toPayload = (
  message: TikTokMessage,
  kind: TiktokPersonalMessagePayload["messageKind"],
  peerId: string,
): TiktokPersonalMessagePayload => {
  return {
    kind: "message",
    serverMessageId: message.serverMessageId,
    clientMessageId: message.clientMessageId || null,
    conversationId: message.conversationId,
    conversationShortId: message.conversationShortId,
    index: message.index,
    peerId,
    fromSelf: message.isSelf,
    createdAt: message.createdAt > 0 ? Math.trunc(message.createdAt) : null,
    messageKind: kind as TiktokPersonalMessagePayload["messageKind"],
    text: message.text || null,
    image: message.image,
    sticker: message.sticker
      ? {
          url: message.sticker.url,
          width: message.sticker.width,
          height: message.sticker.height,
        }
      : null,
    // A JSON round trip drops anything a job payload cannot carry.
    content:
      kind === "video" || kind === "other"
        ? JSON.parse(JSON.stringify(message.content ?? null))
        : undefined,
  }
}

/** A short scalar of a content field, as it may be logged. */
const logScalar = (value: unknown): string | number | boolean | undefined => {
  if (typeof value === "number" || typeof value === "boolean") {
    return value
  }
  return typeof value === "string" && value.length <= 40 ? value : undefined
}

/**
 * A listener message as it may be logged, to learn what TikTok sends that
 * the channel does not show: its type, who sent it, the conversation's shape
 * and the content's field names, never the text or other values (but
 * TikTok's own type markers like `aweType`).
 */
export const describeTiktokMessage = (
  message: TikTokMessage,
): Record<string, unknown> => {
  const content =
    message.content && typeof message.content === "object"
      ? (message.content as Record<string, unknown>)
      : null
  return {
    type: message.type,
    kind: message.kind,
    isSelf: message.isSelf,
    stranger: message.stranger === true,
    conversationParts: message.conversationId
      ? message.conversationId.split(":").length
      : 0,
    conversationKind: message.conversationId?.split(":")[0],
    hasIndex: Boolean(message.index),
    contentKeys: content
      ? Object.keys(content).slice(0, 30)
      : typeof message.content,
    aweType: content
      ? logScalar(content.aweType ?? content.awe_type)
      : undefined,
    contentType: content ? logScalar(content.type) : undefined,
    extKeys: Object.keys(message.ext ?? {}).slice(0, 30),
  }
}

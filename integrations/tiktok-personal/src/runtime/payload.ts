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

/**
 * Turns a listener message into the job payload, or `null` for what the
 * channel does not handle: system notices, hidden commands, and anything it
 * cannot place in a 1:1 conversation (group chats).
 */
export const toTiktokPersonalPayload = (
  message: TikTokMessage,
  ownUserId: string,
): TiktokPersonalMessagePayload | null => {
  if (message.kind === "system" || message.kind === "command") {
    return null
  }
  const kind = HANDLED_KINDS.has(message.kind) ? message.kind : "other"
  if (
    !(
      message.serverMessageId &&
      message.conversationId &&
      message.conversationShortId &&
      message.index
    )
  ) {
    return null
  }
  // Both directions must sit in a 1:1 conversation between the owner and one
  // peer; an incoming message must also come from that peer. Anything else
  // (a group chat) would merge into the peer's DM and repoint its replies.
  const peerId = peerFromConversationId(message.conversationId, ownUserId)
  if (!peerId || peerId === ownUserId) {
    return null
  }
  if (!message.isSelf && String(message.senderId) !== peerId) {
    return null
  }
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

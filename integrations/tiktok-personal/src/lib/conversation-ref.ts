import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import type { ConversationRef } from "tca-js"

/**
 * TikTok addresses a DM by two ids: the conversation id (`0:1:<uid>:<uid>`)
 * and its numeric short id. ChatbotX keeps both in the conversation's single
 * `channelConversationId` slot as `<shortId>|<conversationId>`; the short id
 * is digits only, so the first `|` always splits them.
 */
const SEPARATOR = "|"
const DIGITS = /^\d+$/

export const encodeConversationRef = (ref: ConversationRef): string =>
  `${ref.conversationShortId}${SEPARATOR}${ref.conversationId}`

export const decodeConversationRef = (
  value: string | null | undefined,
): ConversationRef | null => {
  if (!value) {
    return null
  }
  const at = value.indexOf(SEPARATOR)
  if (at <= 0) {
    return null
  }
  const conversationShortId = value.slice(0, at)
  const conversationId = value.slice(at + 1)
  return DIGITS.test(conversationShortId) && conversationId
    ? { conversationId, conversationShortId }
    : null
}

/**
 * The conversation to send into. TikTok Web cannot open a conversation by
 * user id, so a contact is reachable only once a message has been exchanged
 * with it (received, or typed by the owner on the phone).
 */
export const requireConversationRef = (
  value: string | null | undefined,
): ConversationRef => {
  const ref = decodeConversationRef(value)
  if (!ref) {
    throw new ChannelError(
      "This TikTok contact has no conversation yet: TikTok Web can only reply in a conversation that already has a message",
      ChannelErrorCategory.INVALID_RECIPIENT,
      {
        code: "tiktok_personal_missing_conversation",
        type: "tiktokPersonalError",
      },
    )
  }
  return ref
}

/**
 * The other person in a 1:1 conversation. TikTok's 1:1 conversation id lists
 * both participants (`0:1:<uidA>:<uidB>`); a message the owner sent carries
 * the owner as sender, so the peer is read from the id.
 */
export const peerFromConversationId = (
  conversationId: string,
  ownUserId: string,
): string | null => {
  const parts = conversationId.split(":")
  if (parts.length !== 4) {
    return null
  }
  const others = parts.slice(2).filter((part) => part && part !== ownUserId)
  return others.length === 1 && DIGITS.test(others[0] as string)
    ? (others[0] as string)
    : null
}

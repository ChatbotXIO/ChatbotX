import type { API, TikTokMessage } from "tca-js"

/**
 * Message requests: a conversation from someone the account does not talk to
 * yet. TikTok keeps it out of the normal inbox (and its socket push) until
 * the account replies, which accepts it, so the listener reads the request
 * list itself and hands its messages on like any other.
 */

/** How often the request list is read while the listener runs. */
export const TIKTOK_MESSAGE_REQUEST_POLL_MS = 2 * 60 * 1000
/**
 * Only messages this recent are handed on: an old request (spam the account
 * left alone) must not reach the inbox, where an automatic reply would
 * accept it.
 */
export const TIKTOK_MESSAGE_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000
/** Requests read per poll, newest first. */
const REQUESTS_PER_POLL = 20

export type TiktokMessageRequestPoller = {
  /** Reads the request list and hands on what is new; never throws. */
  poll: () => Promise<{ conversations: number; messages: number }>
}

/**
 * Hands each new message of a recent message request to `deliver`, oldest
 * first. A request is read again only when its last message changed; the
 * inbox drops what it already stored, so a restart re-reading them is safe.
 */
export const createTiktokMessageRequestPoller = (input: {
  api: Pick<API, "getStrangerConversations" | "getStrangerMessages">
  deliver: (message: TikTokMessage) => void
  onError?: (error: unknown) => void
  now?: () => number
  windowMs?: number
}): TiktokMessageRequestPoller => {
  const now = input.now ?? Date.now
  const windowMs = input.windowMs ?? TIKTOK_MESSAGE_REQUEST_WINDOW_MS
  // Conversation short id → index of the last message already handed on.
  const handled = new Map<string, string>()

  const poll = async () => {
    let conversations = 0
    let messages = 0
    try {
      const page = await input.api.getStrangerConversations(
        "0",
        REQUESTS_PER_POLL,
      )
      const since = now() - windowMs
      for (const conversation of page.conversations) {
        const last = conversation.lastMessage
        if (
          !last?.index ||
          last.createdAt < since ||
          handled.get(conversation.conversationShortId) === last.index
        ) {
          continue
        }
        const fetched = await input.api.getStrangerMessages(
          conversation.conversationShortId,
        )
        const fresh = fetched
          .filter((message) => message.createdAt >= since)
          .sort((a, b) => a.createdAt - b.createdAt)
        for (const message of fresh) {
          input.deliver(message)
        }
        handled.set(conversation.conversationShortId, last.index)
        conversations += 1
        messages += fresh.length
      }
    } catch (error) {
      input.onError?.(error)
    }
    return { conversations, messages }
  }

  return { poll }
}

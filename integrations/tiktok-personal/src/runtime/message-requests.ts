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
/** Requests read per page of the list. */
const REQUESTS_PER_PAGE = 20
/** Pages read per poll at most (a bound on one poll's calls). */
const MAX_PAGES_PER_POLL = 10

export type TiktokMessageRequestPoller = {
  /** Reads the request list and hands on what is new; never throws. */
  poll: () => Promise<{ conversations: number; messages: number }>
}

type StrangerConversation = Awaited<
  ReturnType<API["getStrangerConversations"]>
>["conversations"][number]

/**
 * Hands each new message of a recent message request to `deliver`, oldest
 * first, reading every page of the request list. `deliver` resolves `false`
 * (or rejects) when a message could not be queued: the request is then read
 * again on the next poll. A request is otherwise read again only when its
 * last message changed; one that fails to read does not stop the others.
 * The inbox drops what it already stored, so reading a message twice is safe.
 */
export const createTiktokMessageRequestPoller = (input: {
  api: Pick<API, "getStrangerConversations" | "getStrangerMessages">
  deliver: (message: TikTokMessage) => Promise<boolean> | boolean
  onError?: (error: unknown) => void
  now?: () => number
  windowMs?: number
}): TiktokMessageRequestPoller => {
  const now = input.now ?? Date.now
  const windowMs = input.windowMs ?? TIKTOK_MESSAGE_REQUEST_WINDOW_MS
  // Conversation short id → index of the last message already handed on.
  const handled = new Map<string, string>()

  const deliverAll = async (fresh: TikTokMessage[]): Promise<boolean> => {
    let allQueued = true
    for (const message of fresh) {
      try {
        if (!(await input.deliver(message))) {
          allQueued = false
        }
      } catch (error) {
        allQueued = false
        input.onError?.(error)
      }
    }
    return allQueued
  }

  /** Hands on one request's recent messages; how many, or null when it failed. */
  const readRequest = async (
    conversation: StrangerConversation,
    since: number,
  ): Promise<number | null> => {
    const last = conversation.lastMessage
    try {
      const fetched = await input.api.getStrangerMessages(
        conversation.conversationShortId,
      )
      const fresh = fetched
        .filter((message) => message.createdAt >= since)
        .sort((a, b) => a.createdAt - b.createdAt)
      if (!(await deliverAll(fresh))) {
        return null
      }
      if (last?.index) {
        handled.set(conversation.conversationShortId, last.index)
      }
      return fresh.length
    } catch (error) {
      input.onError?.(error)
      return null
    }
  }

  const isDue = (conversation: StrangerConversation, since: number) => {
    const last = conversation.lastMessage
    return Boolean(
      last?.index &&
        last.createdAt >= since &&
        handled.get(conversation.conversationShortId) !== last.index,
    )
  }

  const poll = async () => {
    let conversations = 0
    let messages = 0
    const since = now() - windowMs
    let cursor = "0"
    for (let pageNumber = 0; pageNumber < MAX_PAGES_PER_POLL; pageNumber++) {
      let page: Awaited<ReturnType<API["getStrangerConversations"]>>
      try {
        page = await input.api.getStrangerConversations(
          cursor,
          REQUESTS_PER_PAGE,
        )
      } catch (error) {
        input.onError?.(error)
        break
      }
      for (const conversation of page.conversations) {
        if (!isDue(conversation, since)) {
          continue
        }
        const handedOn = await readRequest(conversation, since)
        if (handedOn !== null) {
          conversations += 1
          messages += handedOn
        }
      }
      if (!(page.hasMore && page.cursor) || page.cursor === cursor) {
        break
      }
      cursor = page.cursor
    }
    return { conversations, messages }
  }

  return { poll }
}

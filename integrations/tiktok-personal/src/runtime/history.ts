import type { IncomingContact } from "@chatbotx.io/sdk"
import type { API, ConversationRef, TikTokMessage } from "tca-js"
import { toIncomingContact } from "../handlers/contact"
import { peerFromConversationId } from "../lib/conversation-ref"
import type { TiktokPersonalMessagePayload } from "../schema"
import { toTiktokPersonalPayload } from "./payload"

/**
 * Reads a personal TikTok account's old 1:1 chats for the old message sync
 * (docs/tiktok-personal.md, "Old message sync"). TikTok keeps DM history on
 * its servers, so this pages TikTok Web's own inbox calls: the conversation
 * list (10 per page, with each one's newest message), then each
 * conversation's messages, newest first, 50 at a time. Every call waits
 * `pauseMs` first so the account never fires calls back to back.
 */

/** The calls the sync needs; a test passes a fake. */
export type TiktokHistoryApi = Pick<
  API,
  "getConversations" | "getMessages" | "getUsers"
>

/** Messages asked for per call (TikTok Web's cap). */
export const TIKTOK_HISTORY_MESSAGES_PER_PAGE = 50
/** Profiles asked for per `getUsers` call. */
const USERS_PER_REQUEST = 20

export type TiktokHistoryConversation = {
  ref: ConversationRef
  peerId: string
  /** Time of its newest message (ms), `null` when the page did not carry one. */
  newestAt: number | null
}

type Paced = {
  api: TiktokHistoryApi
  pauseMs: number
  signal: AbortSignal
}

const abortError = (): Error => {
  const error = new Error("TikTok history sync aborted")
  error.name = "AbortError"
  return error
}

/** Waits `ms`, or throws at once when `signal` aborts. */
export const pauseFor = (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) {
    return Promise.reject(abortError())
  }
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

const newestByConversation = (
  messages: TikTokMessage[],
): Map<string, number> => {
  const newest = new Map<string, number>()
  for (const message of messages) {
    if (message.createdAt > (newest.get(message.conversationId) ?? 0)) {
      newest.set(message.conversationId, message.createdAt)
    }
  }
  return newest
}

/**
 * The account's 1:1 conversations with a message at or after `cutoff`, newest
 * first, at most `max`. Group chats count as `skipped`. Stops at the first
 * page whose conversations are all older than the cutoff (TikTok lists the
 * most recent first), at the last page, or at `max`.
 */
export const listTiktokHistoryConversations = async (
  input: Paced & { ownUserId: string; cutoff: number; max: number },
): Promise<{ conversations: TiktokHistoryConversation[]; skipped: number }> => {
  const found = new Map<string, TiktokHistoryConversation>()
  let skipped = 0
  let cursor: string | undefined
  while (found.size < input.max) {
    await pauseFor(input.pauseMs, input.signal)
    const page = await input.api.getConversations(cursor)
    const newest = newestByConversation(page.messages)
    let recentOnPage = 0
    for (const conversation of page.conversations) {
      const newestAt = newest.get(conversation.conversationId) ?? null
      if (newestAt !== null && newestAt < input.cutoff) {
        continue
      }
      recentOnPage += 1
      const peerId = peerFromConversationId(
        conversation.conversationId,
        input.ownUserId,
      )
      if (!peerId || peerId === input.ownUserId) {
        skipped += 1
        continue
      }
      if (found.size < input.max && !found.has(conversation.conversationId)) {
        found.set(conversation.conversationId, {
          ref: {
            conversationId: conversation.conversationId,
            conversationShortId: conversation.conversationShortId,
          },
          peerId,
          newestAt,
        })
      }
    }
    // The cursor counts the conversations read so far; one that does not move
    // would page forever.
    const moved = page.cursor && page.cursor !== cursor
    if (!(page.hasMore && moved) || recentOnPage === 0) {
      break
    }
    cursor = page.cursor
  }
  return { conversations: [...found.values()], skipped }
}

/**
 * Pages one conversation's messages back to `cutoff` and hands each page,
 * turned into job payloads, to `onPage` (system notices and hidden commands
 * left out). Returns how many messages it handed over.
 */
export const fetchTiktokConversationHistory = async (
  input: Paced & {
    ref: ConversationRef
    ownUserId: string
    cutoff: number
    onPage: (payloads: TiktokPersonalMessagePayload[]) => Promise<void>
  },
): Promise<number> => {
  const seen = new Set<string>()
  let before: string | undefined
  let handed = 0
  for (;;) {
    await pauseFor(input.pauseMs, input.signal)
    const page = await input.api.getMessages(input.ref, {
      limit: TIKTOK_HISTORY_MESSAGES_PER_PAGE,
      ...(before ? { before } : {}),
    })
    let reachedCutoff = false
    const payloads: TiktokPersonalMessagePayload[] = []
    for (const message of page.messages) {
      if (message.createdAt > 0 && message.createdAt < input.cutoff) {
        reachedCutoff = true
        continue
      }
      if (seen.has(message.serverMessageId)) {
        continue
      }
      seen.add(message.serverMessageId)
      const payload = toTiktokPersonalPayload(message, input.ownUserId)
      if (payload) {
        payloads.push(payload)
      }
    }
    if (payloads.length > 0) {
      await input.onPage(payloads)
      handed += payloads.length
    }
    const oldest = page.messages.at(-1)?.index
    // `before` that does not move (an inclusive bound on a one-message page)
    // would read the same page forever.
    if (reachedCutoff || !page.hasMore || !oldest || oldest === before) {
      return handed
    }
    before = oldest
  }
}

/**
 * Profiles of `uids` (name, `@username`, avatar), asked in groups. A group
 * TikTok refuses leaves its people with only their uid: the sync still
 * imports their messages.
 */
export const fetchTiktokHistoryContacts = async (
  input: Paced & { uids: string[] },
): Promise<{ contacts: Map<string, IncomingContact>; failed: number }> => {
  const contacts = new Map<string, IncomingContact>()
  let failed = 0
  for (let index = 0; index < input.uids.length; index += USERS_PER_REQUEST) {
    const group = input.uids.slice(index, index + USERS_PER_REQUEST)
    await pauseFor(input.pauseMs, input.signal)
    try {
      const users = await input.api.getUsers(group)
      for (const user of users) {
        contacts.set(user.uid, toIncomingContact(user.uid, user))
      }
    } catch {
      failed += group.length
    }
  }
  for (const uid of input.uids) {
    if (!contacts.has(uid)) {
      contacts.set(uid, toIncomingContact(uid, undefined))
    }
  }
  return { contacts, failed }
}

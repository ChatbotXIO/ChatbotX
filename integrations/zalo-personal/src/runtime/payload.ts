import type { Message } from "zca-js"
import { ThreadType } from "zca-js"
import type { ZaloPersonalMessagePayload } from "../schema"

const toEpochMs = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? Math.trunc(parsed)
    : null
}

/** One answer to a request for old messages (`requestHistory`). */
export type ZaloHistoryPage = {
  /** The 1:1 messages the channel keeps, as job payloads. */
  messages: ZaloPersonalMessagePayload[]
  /** Every message Zalo returned, groups and recalls included. */
  rawCount: number
  /** The oldest message Zalo returned: the cursor of the next request. */
  oldest: { msgId: string; ts: number | null } | null
}

/**
 * Shapes one `old_messages` answer. The cursor is taken from every message
 * Zalo returned, kept or not, so a page holding only group chats still moves
 * the sync further back.
 */
export const toZaloHistoryPage = (
  messages: Message[],
  ownUserId: string,
): ZaloHistoryPage => {
  let oldest: ZaloHistoryPage["oldest"] = null
  const payloads: ZaloPersonalMessagePayload[] = []
  for (const message of messages) {
    const msgId = message.data?.msgId ? String(message.data.msgId) : ""
    if (msgId) {
      const ts = toEpochMs(message.data.ts)
      const isOlder =
        !oldest || (ts !== null && (oldest.ts === null || ts < oldest.ts))
      if (isOlder) {
        oldest = { msgId, ts }
      }
    }
    const payload = toZaloPersonalPayload(message, ownUserId)
    if (payload) {
      payloads.push(payload)
    }
  }
  return { messages: payloads, rawCount: messages.length, oldest }
}

/**
 * Turns a listener message into the job payload, or `null` for what the
 * channel does not handle: group chats (1:1 only), recalled messages, and
 * notes the owner sends to their own "My Cloud" thread.
 */
export const toZaloPersonalPayload = (
  message: Message,
  ownUserId: string,
): ZaloPersonalMessagePayload | null => {
  if (message.type !== ThreadType.User) {
    return null
  }
  const { data } = message
  const threadId = String(message.threadId ?? "")
  if (!(threadId && data.msgId) || threadId === ownUserId) {
    return null
  }
  const content =
    typeof data.content === "string" ||
    (data.content && typeof data.content === "object")
      ? (data.content as ZaloPersonalMessagePayload["content"])
      : null
  return {
    kind: "message",
    msgId: String(data.msgId),
    cliMsgId: data.cliMsgId ? String(data.cliMsgId) : null,
    threadId,
    fromSelf: message.isSelf,
    senderName: typeof data.dName === "string" ? data.dName : null,
    ts: toEpochMs(data.ts),
    msgType: String(data.msgType ?? "webchat"),
    // A JSON round trip drops anything a job payload cannot carry.
    content: content === null ? null : JSON.parse(JSON.stringify(content)),
  }
}

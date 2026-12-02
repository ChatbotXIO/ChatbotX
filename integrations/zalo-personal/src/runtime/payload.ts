import type { Message } from "zca-js"
import { ThreadType } from "zca-js"
import type { ZaloPersonalMessagePayload } from "../schema"

const toEpochMs = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? Math.trunc(parsed)
    : null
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

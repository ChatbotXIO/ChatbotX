import type { ZaloPersonalMessagePayload } from "../../schema"
import type { SyncAttach, SyncMessage } from "./proto"

/** Sync `msgType` → the message type the live socket reports (Zalo Web's map). */
const MSG_TYPE_NAMES: Record<number, string> = {
  0: "webchat",
  2: "chat.doodle",
  3: "chat.photo",
  4: "chat.photo",
  6: "chat.voice",
  10: "chat.sticker",
  12: "chat.recommended",
  15: "chat.list.action",
  18: "chat.location.new",
  19: "chat.video.msg",
  22: "share.file",
  23: "chat.gif",
  24: "chat.webcontent",
  25: "chat.video.live.msg",
  31: "chat.photo",
  53: "chat.webcontent.v2",
}

const TEXT_TYPE = 0
/** An undo (recall) record; the original stays out of the import. */
const UNDO_TYPE = 36

/** An attachment in the shape the live socket sends it in `content`. */
const toContent = (attach: SyncAttach): Record<string, unknown> => ({
  title: attach.title,
  description: attach.description,
  href: attach.href,
  thumb: attach.thumb,
  params: attach.params,
  action: attach.action,
  type: attach.type,
  childnumber: attach.childNumber,
  ...(attach.catId ? { catId: attach.catId } : {}),
  ...(attach.id ? { id: attach.id } : {}),
})

/**
 * One synced 1:1 message as the channel's job payload, or `null` for what
 * the import leaves out (recalls, types Zalo Web itself does not show).
 * `peerGlobalId` names the other person: their messages are incoming.
 */
export const toPhoneSyncPayload = (
  message: SyncMessage,
  peer: { globalId: string; uid: string },
): ZaloPersonalMessagePayload | null => {
  const msgType = MSG_TYPE_NAMES[message.msgType]
  if (!msgType || message.msgType === UNDO_TYPE || !message.globalId) {
    return null
  }
  if (message.globalId === "0") {
    return null
  }
  const attach = message.attachs[0]
  let content: ZaloPersonalMessagePayload["content"]
  if (message.msgType === TEXT_TYPE) {
    content =
      attach?.action === "rtf"
        ? toContent({ ...attach, title: attach.title || message.content })
        : message.content
  } else {
    content = attach ? toContent(attach) : message.content || null
  }
  return {
    kind: "message",
    msgId: message.globalId,
    cliMsgId: message.clientId === "0" ? null : message.clientId,
    threadId: peer.uid,
    fromSelf: message.senderId !== peer.globalId,
    senderName: null,
    ts: message.timestamp > 0 ? message.timestamp : null,
    msgType,
    content,
  }
}

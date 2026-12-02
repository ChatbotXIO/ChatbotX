import { CloseReason, type Message, ThreadType } from "zca-js"
import { loginWithSession } from "../lib/client"
import { logger } from "../lib/logger"
import type { ZaloUploadDone } from "../lib/upload-relay"
import type {
  ZaloPersonalAuthValue,
  ZaloPersonalMessagePayload,
} from "../schema"
import {
  toZaloHistoryPage,
  toZaloPersonalPayload,
  type ZaloHistoryPage,
} from "./payload"

/**
 * Why a listener ended for good (after the library's own reconnects):
 * - `replaced`: another Zalo Web session opened for the account (the user
 *   opened chat.zalo.me, or a second server). Reconnecting would just kick
 *   that one out in turn, so the channel waits for the user.
 * - `closed`: any other final close (network gone, Zalo restarting). Safe to
 *   start again after a pause.
 */
export type ZaloListenerEndReason = "replaced" | "closed"

export type ZaloListenerHandlers = {
  onMessage: (payload: ZaloPersonalMessagePayload) => void
  /**
   * Zalo finished processing a file the account uploaded (a video, voice
   * clip or other file). The send that uploaded it waits for this; see
   * `lib/upload-relay.ts`.
   */
  onUploadDone?: (upload: ZaloUploadDone) => void
  onConnected?: () => void
  onEnd: (reason: ZaloListenerEndReason, code: number) => void
}

export type ZaloListenerHandle = {
  zaloUserId: string
  stop: () => void
  /**
   * Asks Zalo for a page of old 1:1 messages across every chat, older than
   * `lastId` (the newest page when `null`), and waits for the answer. Only one
   * request at a time; rejects after `HISTORY_REQUEST_TIMEOUT_MS`, or at once
   * when the listener has stopped.
   */
  requestHistory: (lastId: string | null) => Promise<ZaloHistoryPage>
}

/** How long a request for old messages waits for Zalo's answer. */
export const HISTORY_REQUEST_TIMEOUT_MS = 30_000

const REPLACED_CODES = new Set<number>([
  CloseReason.DuplicateConnection,
  CloseReason.KickConnection,
])

/**
 * Logs in with the stored session and opens the account's message socket.
 * Throws a `ChannelError` when the login fails (see `loginWithSession`).
 * After `stop()` the handle is inert: the library may still try to reconnect
 * on its own (a manual close can be in Zalo's retry list), so any connection
 * it opens afterwards is closed at once and no event is reported.
 */
export const startZaloListener = async (
  auth: ZaloPersonalAuthValue,
  handlers: ZaloListenerHandlers,
): Promise<ZaloListenerHandle> => {
  const api = await loginWithSession(auth)
  const ownUserId = String(api.getOwnId())
  const { listener } = api
  let stopped = false
  let ended = false
  let pendingHistory: {
    resolve: (page: ZaloHistoryPage) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null

  const settleHistory = (): typeof pendingHistory => {
    const pending = pendingHistory
    pendingHistory = null
    if (pending) {
      clearTimeout(pending.timer)
    }
    return pending
  }

  const stop = () => {
    if (stopped) {
      return
    }
    stopped = true
    settleHistory()?.reject(new Error("The Zalo personal listener stopped"))
    try {
      listener.stop()
    } catch (error) {
      logger.warn({ err: error }, "Stopping a Zalo personal listener failed")
    }
  }

  listener.on("connected", () => {
    if (stopped) {
      listener.stop()
      return
    }
    handlers.onConnected?.()
  })
  listener.on("message", (message: Message) => {
    if (stopped) {
      return
    }
    try {
      const payload = toZaloPersonalPayload(message, ownUserId)
      if (payload) {
        handlers.onMessage(payload)
      }
    } catch (error) {
      logger.error({ err: error }, "Could not read a Zalo personal message")
    }
  })
  listener.on("upload_attachment", (data) => {
    if (stopped || !(data?.fileId && data.fileUrl)) {
      return
    }
    try {
      handlers.onUploadDone?.({
        fileId: String(data.fileId),
        fileUrl: String(data.fileUrl),
      })
    } catch (error) {
      logger.error({ err: error }, "Could not relay a Zalo personal upload")
    }
  })
  listener.on("old_messages", (messages: Message[], threadType: ThreadType) => {
    if (threadType !== ThreadType.User) {
      return
    }
    const pending = settleHistory()
    if (!pending) {
      return
    }
    try {
      pending.resolve(toZaloHistoryPage(messages, ownUserId))
    } catch (error) {
      pending.reject(
        error instanceof Error ? error : new Error("Unreadable old messages"),
      )
    }
  })
  const requestHistory = (lastId: string | null): Promise<ZaloHistoryPage> => {
    if (stopped) {
      return Promise.reject(new Error("The Zalo personal listener stopped"))
    }
    if (pendingHistory) {
      return Promise.reject(
        new Error("A request for old Zalo messages is already waiting"),
      )
    }
    return new Promise<ZaloHistoryPage>((resolve, reject) => {
      // The library sends nothing when the socket is not open, so a missing
      // answer is the only sign the request went nowhere.
      const timer = setTimeout(() => {
        settleHistory()?.reject(
          new Error("Zalo did not answer the request for old messages"),
        )
      }, HISTORY_REQUEST_TIMEOUT_MS)
      pendingHistory = { resolve, reject, timer }
      try {
        listener.requestOldMessages(ThreadType.User, lastId)
      } catch (error) {
        settleHistory()?.reject(
          error instanceof Error ? error : new Error("Request failed"),
        )
      }
    })
  }
  const end = (reason: ZaloListenerEndReason, code: number) => {
    if (stopped || ended) {
      return
    }
    ended = true
    stop()
    handlers.onEnd(reason, code)
  }
  // A replaced session ends here, before the library's own retry could
  // reconnect and kick the user's Zalo Web session out in turn.
  listener.on("disconnected", (code: number) => {
    if (REPLACED_CODES.has(code)) {
      end("replaced", code)
    }
  })
  listener.on("closed", (code: number) => {
    end(REPLACED_CODES.has(code) ? "replaced" : "closed", code)
  })
  listener.on("error", (error: unknown) => {
    if (!stopped) {
      logger.warn(
        { err: error, zaloUserId: ownUserId },
        "Zalo personal listener error",
      )
    }
  })

  listener.start({ retryOnClose: true })
  return { zaloUserId: ownUserId, stop, requestHistory }
}

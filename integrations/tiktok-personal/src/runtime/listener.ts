import type { API, TikTokMessage } from "tca-js"
import { loginWithSession } from "../lib/client"
import { isTiktokPersonalSessionError } from "../lib/error-mapper"
import { logger } from "../lib/logger"
import type {
  TiktokPersonalAuthValue,
  TiktokPersonalMessagePayload,
} from "../schema"
import {
  createTiktokMessageRequestPoller,
  TIKTOK_MESSAGE_REQUEST_POLL_MS,
} from "./message-requests"
import { describeTiktokMessage, readTiktokPersonalMessage } from "./payload"

/** Why a listener ended for good: `expired` needs a new QR scan. */
export type TiktokListenerEndReason = "expired" | "closed"

export type TiktokListenerHandlers = {
  /**
   * Queues one message. Resolves `false` (or rejects) when it could not be
   * queued, so a message request read by polling is tried again later.
   */
  onMessage: (
    payload: TiktokPersonalMessagePayload,
  ) => Promise<boolean> | boolean | undefined
  onConnected?: () => void
  /**
   * The socket closed (the library reconnects by itself). Fires once per
   * close; `onConnected` is what ends a streak of them.
   */
  onConnectionFailure?: (code: number) => void
  onEnd: (reason: TiktokListenerEndReason, code: number) => void
}

export type TiktokListenerHandle = {
  tiktokUserId: string
  stop: () => void
}

/**
 * How often the session is checked while the socket is open. The socket
 * itself keeps reconnecting with dead cookies, so expiry is only seen here.
 */
const SESSION_CHECK_MS = 10 * 60 * 1000

/**
 * True only when TikTok refused the session. `isAlive()` also answers false
 * when the request fails on the network, so a false is confirmed with a fresh
 * login: tca-js throws `SESSION_EXPIRED` there only for a logged-out cookie,
 * and anything else (network, timeout) keeps the socket running.
 */
export const checkSession = async (
  api: Pick<API, "isAlive">,
  auth: TiktokPersonalAuthValue,
  login: (auth: TiktokPersonalAuthValue) => Promise<unknown> = loginWithSession,
): Promise<boolean> => {
  if (await api.isAlive()) {
    return false
  }
  try {
    await login(auth)
    return false
  } catch (error) {
    if (isTiktokPersonalSessionError(error)) {
      return true
    }
    throw error
  }
}

/**
 * Logs in with the stored session and opens the account's message socket.
 * Throws a `ChannelError` when the login fails (see `loginWithSession`).
 * The library reconnects a dropped socket on its own; `onEnd` fires only
 * when the session is gone (`expired`). After `stop()` the handle is inert.
 */
export const startTiktokListener = async (
  auth: TiktokPersonalAuthValue,
  handlers: TiktokListenerHandlers,
): Promise<TiktokListenerHandle> => {
  const api = await loginWithSession(auth)
  const ownUserId = String(api.getOwnId())
  const { listener } = api
  let stopped = false

  const stop = () => {
    if (stopped) {
      return
    }
    stopped = true
    clearInterval(sessionCheck)
    clearInterval(requestPoll)
    try {
      listener.stop()
    } catch (error) {
      logger.warn({ err: error }, "Stopping a TikTok personal listener failed")
    }
  }

  const end = (reason: TiktokListenerEndReason, code: number) => {
    if (stopped) {
      return
    }
    stop()
    handlers.onEnd(reason, code)
  }

  const sessionCheck = setInterval(() => {
    checkSession(api, auth)
      .then((expired) => {
        if (expired) {
          end("expired", 0)
        }
      })
      .catch((error: unknown) => {
        logger.warn(
          { err: error, tiktokUserId: ownUserId },
          "Checking a TikTok personal session failed",
        )
      })
  }, SESSION_CHECK_MS)
  sessionCheck.unref?.()

  listener.on("connected", () => {
    if (stopped) {
      listener.stop()
      return
    }
    handlers.onConnected?.()
    pollRequests()
  })
  /**
   * Reads and queues one message. `false` only when it could not be queued
   * (or the listener stopped): a skipped or unreadable message counts as
   * handled, since reading it again would not change it. Never rejects.
   */
  const handleMessage = async (message: TikTokMessage): Promise<boolean> => {
    if (stopped) {
      return false
    }
    let payload: TiktokPersonalMessagePayload
    try {
      const read = readTiktokPersonalMessage(message, ownUserId)
      if ("dropped" in read) {
        // What TikTok sends that the inbox never shows (debugging).
        logger.info(
          {
            tiktokUserId: ownUserId,
            reason: read.dropped,
            message: describeTiktokMessage(message),
          },
          "TikTok personal listener skipped a message",
        )
        return true
      }
      if (read.payload.messageKind === "other") {
        logger.info(
          { tiktokUserId: ownUserId, message: describeTiktokMessage(message) },
          "TikTok personal listener got a message type it does not show",
        )
      }
      payload = read.payload
    } catch (error) {
      logger.error({ err: error }, "Could not read a TikTok personal message")
      return true
    }
    try {
      return (await handlers.onMessage(payload)) !== false
    } catch {
      return false
    }
  }
  listener.on("message", (message: TikTokMessage) => {
    handleMessage(message).catch(() => undefined)
  })

  // Message requests (from people the account does not talk to yet) stay out
  // of the socket's normal push until the account replies: read them here.
  const requests = createTiktokMessageRequestPoller({
    api,
    deliver: handleMessage,
    onError: (error) => {
      logger.warn(
        { err: error, tiktokUserId: ownUserId },
        "Reading the TikTok personal message requests failed",
      )
    },
  })
  const pollRequests = () => {
    if (stopped) {
      return
    }
    requests
      .poll()
      .then(({ conversations, messages }) => {
        if (messages > 0) {
          logger.info(
            { tiktokUserId: ownUserId, conversations, messages },
            "TikTok personal message requests handed to the inbox",
          )
        }
      })
      .catch(() => undefined)
  }
  const requestPoll = setInterval(pollRequests, TIKTOK_MESSAGE_REQUEST_POLL_MS)
  requestPoll.unref?.()
  // Pushes that are not new messages (e.g. a message request from someone
  // the account does not talk to yet), logged once per command and socket.
  const seenFrameCommands = new Set<number>()
  listener.on(
    "otherFrame",
    ({ cmd, bytes }: { cmd: number; bytes: number }) => {
      if (stopped || seenFrameCommands.has(cmd)) {
        return
      }
      seenFrameCommands.add(cmd)
      logger.info(
        { tiktokUserId: ownUserId, cmd, bytes },
        "TikTok personal listener skipped a push that is not a new message",
      )
    },
  )
  listener.on("closed", (code: number) => {
    if (!stopped) {
      handlers.onConnectionFailure?.(code)
    }
  })
  listener.on("error", (error: Error) => {
    if (!stopped) {
      logger.warn(
        { err: error, tiktokUserId: ownUserId },
        "TikTok personal listener error",
      )
    }
  })

  listener.start({ retryOnClose: true })
  return { tiktokUserId: ownUserId, stop }
}

import type { TemplatedApp, WebSocket } from "uWebSockets.js"
import { createHash, timingSafeEqual } from "node:crypto"
import {
  AUDIOCODES_BASE_SESSION_PARAMS,
  AUDIOCODES_COLLECT_SESSION_PARAMS,
  AUDIOCODES_NOTIFY_CHANNEL,
  audiocodesConfig,
  audiocodesFrame,
  type Redis,
  type VoiceAudioCodesLink,
  type VoiceCallSessionStore,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import {
  baseBehavior,
  readUpgradeRequest,
  upgradeSocket,
  writeStatus,
  writeUnauthorized,
} from "./gateway-shared"
import { endSocket } from "./lib/socket-end"
import { logger } from "./logger"

/** Same rule as the builder's Bot API route: ids land in URLs and Redis keys. */
const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,128}$/
const BEARER = /^Bearer\s+(\S+)$/i
const REPLACED_CLOSE_CODE = 4000
/** Ends a socket that cannot deliver; LiveHub reconnects and the open reruns. */
const DELIVERY_FAILED_CLOSE_CODE = 1011
const SEND_DROPPED = 2

type VoiceSocketData = {
  conversationId: string
  closed: boolean
  /** Set once the base config went out; until then only the open task sends. */
  ready: boolean
}

type VoiceSocket = WebSocket<VoiceSocketData>

type HeldSocket = { data: VoiceSocketData; socket: VoiceSocket }

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex")

const tokenMatches = (token: string, tokenHash: string): boolean => {
  const actual = Buffer.from(sha256Hex(token), "utf8")
  const expected = Buffer.from(tokenHash, "utf8")
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

const decodeConversationId = (encoded: string | undefined): string | null => {
  if (!encoded) {
    return null
  }
  try {
    const decoded = decodeURIComponent(encoded)
    return CONVERSATION_ID.test(decoded) ? decoded : null
  } catch {
    return null
  }
}

/**
 * LiveHub's outgoing WebSocket for one AudioCodes conversation. LiveHub never
 * sends on it; ChatbotX pushes frames into the conversation's Redis outbox
 * (builder route, worker) and PUBLISHes its id on the notify channel; the
 * instance holding the socket drains the outbox and sends.
 *
 * Per conversation, every send runs on one promise chain, so a reconnect's
 * config + drain and a notify's drain never interleave on a socket.
 */
export const createVoiceAudioCodesSocket = ({
  app,
  link = voiceAudioCodesLink,
  sessions = voiceCallSessionStore,
  subscriber,
}: {
  app: Pick<TemplatedApp, "ws">
  /** Injectable for tests; defaults to the shared cache-backed link. */
  link?: Pick<VoiceAudioCodesLink, "drain" | "getConversation" | "requeueFront">
  sessions?: Pick<VoiceCallSessionStore, "get">
  subscriber: Redis
}): { close: () => Promise<void> } => {
  const held = new Map<string, HeldSocket>()
  const chains = new Map<string, Promise<void>>()
  const queuedFlushes = new Set<string>()
  let stopped = false

  const enqueue = (conversationId: string, task: () => Promise<void>): void => {
    const previous = chains.get(conversationId) ?? Promise.resolve()
    const next = previous.then(task).catch((error: unknown) => {
      logger.error(
        { err: error, conversationId },
        "AudioCodes socket delivery failed",
      )
    })
    chains.set(conversationId, next)
    next.then(() => {
      if (chains.get(conversationId) === next) {
        chains.delete(conversationId)
      }
    })
  }

  const isCurrent = (conversationId: string, entry: HeldSocket): boolean =>
    held.get(conversationId) === entry && !entry.data.closed

  /**
   * Drops a socket that could not deliver (a failed send, or a Redis error
   * in its open or drain task). Left open it would stay held and silent;
   * closed, LiveHub reconnects within ~0.1 s and the open task reruns.
   */
  const failSocket = (entry: HeldSocket, reason: string): void => {
    if (entry.data.closed) {
      return
    }
    entry.data.closed = true
    try {
      endSocket(entry.socket, DELIVERY_FAILED_CLOSE_CODE, reason)
    } catch {
      // uWS throws on a socket it has already closed.
    }
  }

  /** Runs a socket's task; any error drops the socket (see failSocket). */
  const runForSocket = async (
    entry: HeldSocket,
    task: () => Promise<void>,
  ): Promise<void> => {
    try {
      await task()
    } catch (error) {
      logger.error(
        { err: error, conversationId: entry.data.conversationId },
        "AudioCodes socket delivery failed; closing the socket",
      )
      failSocket(entry, "delivery-failed")
    }
  }

  /** Sends in order; returns the frames that did not go out. */
  const sendFrames = (entry: HeldSocket, frames: string[]): string[] => {
    for (const [index, frame] of frames.entries()) {
      if (entry.data.closed) {
        return frames.slice(index)
      }
      let status: number
      try {
        status = entry.socket.send(frame, false)
      } catch {
        // uWS throws on a socket it has already closed.
        failSocket(entry, "send-failed")
        return frames.slice(index)
      }
      if (status === SEND_DROPPED) {
        // Ended so the requeued frames' notify cannot loop on this socket.
        failSocket(entry, "send-dropped")
        return frames.slice(index)
      }
    }
    return []
  }

  const requeue = async (
    conversationId: string,
    frames: string[],
  ): Promise<void> => {
    if (frames.length === 0) {
      return
    }
    try {
      await link.requeueFront(conversationId, frames)
    } catch (error) {
      logger.error(
        { err: error, conversationId, frames: frames.length },
        "AudioCodes frames lost: requeue after a failed send failed",
      )
    }
  }

  const drainTo = async (
    conversationId: string,
    entry: HeldSocket,
  ): Promise<void> => {
    if (!isCurrent(conversationId, entry)) {
      return
    }
    const frames = await link.drain(conversationId)
    if (frames.length === 0) {
      return
    }
    const unsent = isCurrent(conversationId, entry)
      ? sendFrames(entry, frames)
      : frames
    await requeue(conversationId, unsent)
  }

  const flush = (conversationId: string): void => {
    if (queuedFlushes.has(conversationId)) {
      return
    }
    queuedFlushes.add(conversationId)
    enqueue(conversationId, async () => {
      queuedFlushes.delete(conversationId)
      const entry = held.get(conversationId)
      // A socket still waiting for its config is drained by its open task.
      if (entry?.data.ready) {
        await runForSocket(entry, () => drainTo(conversationId, entry))
      }
    })
  }

  /** Base config (plus collect params) first, then one drain. */
  const openTask = async (entry: HeldSocket): Promise<void> => {
    const { conversationId } = entry.data
    if (!isCurrent(conversationId, entry)) {
      return
    }
    const session = await sessions.get(conversationId)
    if (!isCurrent(conversationId, entry)) {
      return
    }
    const config = audiocodesFrame([
      audiocodesConfig({
        ...AUDIOCODES_BASE_SESSION_PARAMS,
        ...(session?.dtmfCollect ? AUDIOCODES_COLLECT_SESSION_PARAMS : {}),
      }),
    ])
    if (sendFrames(entry, [config]).length > 0) {
      return
    }
    entry.data.ready = true
    await drainTo(conversationId, entry)
  }

  const onOpen = (entry: HeldSocket): void => {
    const { conversationId } = entry.data
    const previous = held.get(conversationId)
    held.set(conversationId, entry)
    if (previous && !previous.data.closed) {
      previous.data.closed = true
      endSocket(previous.socket, REPLACED_CLOSE_CODE, "replaced")
    }
    enqueue(conversationId, () => runForSocket(entry, () => openTask(entry)))
  }

  const onMessage = (channel: string, conversationId: string): void => {
    if (channel === AUDIOCODES_NOTIFY_CHANNEL && held.has(conversationId)) {
      flush(conversationId)
    }
  }
  subscriber.on("message", onMessage)
  subscriber.subscribe(AUDIOCODES_NOTIFY_CHANNEL).catch((error: unknown) => {
    logger.error({ err: error }, "AudioCodes notify subscription failed")
  })

  app.ws<VoiceSocketData>("/voice/audiocodes/:conversationId", {
    ...baseBehavior,
    upgrade: (res, req, context) => {
      let aborted = false
      res.onAborted(() => {
        aborted = true
      })
      const conversationId = decodeConversationId(
        req.getParameter("conversationId"),
      )
      const token = BEARER.exec(req.getHeader("authorization"))?.[1]
      const requestHeaders = readUpgradeRequest(req)
      if (!conversationId) {
        writeStatus(res, "404 Not Found")
        return
      }
      if (!token) {
        writeUnauthorized(res)
        return
      }
      ;(async () => {
        try {
          const record = await link.getConversation(conversationId)
          if (aborted) {
            return
          }
          if (!record) {
            writeStatus(res, "404 Not Found")
            return
          }
          if (!tokenMatches(token, record.tokenHash)) {
            logger.warn(
              { conversationId, workspaceId: record.workspaceId },
              "AudioCodes socket bearer rejected",
            )
            writeUnauthorized(res)
            return
          }
          upgradeSocket<VoiceSocketData>({
            context,
            headers: requestHeaders,
            res,
            socketData: { closed: false, conversationId, ready: false },
          })
        } catch (error) {
          logger.error(
            { err: error, conversationId },
            "AudioCodes socket upgrade failed",
          )
          if (!aborted) {
            writeStatus(res, "503 Service Unavailable")
          }
        }
      })()
    },
    open: (socket) => {
      const data = socket.getUserData()
      if (stopped) {
        data.closed = true
        endSocket(socket, 1001, "shutting-down")
        return
      }
      onOpen({ data, socket })
    },
    close: (socket) => {
      const data = socket.getUserData()
      data.closed = true
      const entry = held.get(data.conversationId)
      if (entry?.data === data) {
        held.delete(data.conversationId)
      }
    },
  })

  return {
    close: async () => {
      stopped = true
      subscriber.off("message", onMessage)
      await Promise.allSettled([...chains.values()])
    },
  }
}

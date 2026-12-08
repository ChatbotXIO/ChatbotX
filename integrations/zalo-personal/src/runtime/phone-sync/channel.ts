import type { API } from "zca-js"
import { logger } from "../../lib/logger"
import {
  PHONE_SYNC_CMD,
  type PhoneSyncChannel,
  type PhoneSyncEvent,
  type PhoneSyncReply,
} from "./session"

/** A socket frame as the patched zca-js reports it (`raw_frame`). */
type RawFrame = {
  cmd: number
  subCmd: number
  decode: () => Promise<unknown>
}

type Pending = {
  cmd: number
  resolve: (reply: PhoneSyncReply) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const CONTROL_CMD = 601
const SYNC_ACT_TYPE = "transfer_sync2"
const TRANSFER_AFTER_LOGIN = "transfer_after_login"
/** `pc: 0` marks a web client in `transfer_after_login`. */
const WEB_CLIENT = 0
/** How long the QR login's one-time transfer key stays usable here. */
const TEMP_KEY_TTL_MS = 10 * 60 * 1000
const REPLY_CMDS = new Set<number>(Object.values(PHONE_SYNC_CMD))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseMaybeJson = (value: unknown): unknown => {
  if (typeof value !== "string") {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/**
 * Walks a reply down its `data` wrappers (some are JSON strings) and returns
 * the layers, outermost first: Zalo nests `{error_code, data: {reqId, ...}}`
 * at a depth that varies by command.
 */
const replyLayers = (decoded: unknown): Record<string, unknown>[] => {
  const layers: Record<string, unknown>[] = []
  let current = parseMaybeJson(decoded)
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    layers.push(current)
    current = parseMaybeJson(current.data)
  }
  return layers
}

const toReply = (layers: Record<string, unknown>[]): PhoneSyncReply => {
  const withCode = layers.find((layer) => typeof layer.error_code === "number")
  const deepest = layers.at(-1)
  return {
    code: (withCode?.error_code as number | undefined) ?? 0,
    message: String(withCode?.error_message ?? ""),
    data: deepest?.data ?? deepest ?? null,
  }
}

const readControls = (decoded: unknown): Record<string, unknown>[] => {
  for (const layer of replyLayers(decoded)) {
    if (Array.isArray(layer.controls)) {
      return layer.controls.filter(isRecord)
    }
  }
  return []
}

/**
 * The phone sync's view of one account socket: sends sync commands and
 * matches Zalo's answers by `reqId`, and hands `transfer_sync2` control
 * events to the running session.
 */
export const createPhoneSyncChannel = (
  listener: API["listener"],
): PhoneSyncChannel & { close: () => void } => {
  const pending = new Map<string, Pending>()
  const listeners = new Set<(event: PhoneSyncEvent) => void>()
  let tempKey: { value: string; at: number } | null = null
  let nextId = 1

  const emit = (event: PhoneSyncEvent) => {
    if (
      event.act === TRANSFER_AFTER_LOGIN &&
      typeof event.data.temp_key === "string" &&
      event.data.temp_key &&
      Number(event.data.pc ?? WEB_CLIENT) === WEB_CLIENT
    ) {
      tempKey = { value: event.data.temp_key, at: Date.now() }
    }
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        logger.error({ err: error }, "A Zalo phone sync event handler failed")
      }
    }
  }

  const onControlFrame = (decoded: unknown) => {
    for (const control of readControls(decoded)) {
      const content = isRecord(control.content) ? control.content : null
      if (content?.act_type !== SYNC_ACT_TYPE) {
        continue
      }
      const data = parseMaybeJson(content.data)
      logger.info(
        {
          act: content.act,
          syncId: isRecord(data) ? data.syncId : undefined,
          status: isRecord(data) ? data.status : undefined,
          idx: isRecord(data) ? data.idx : undefined,
          batchType: isRecord(data) ? data.batchType : undefined,
          keys: isRecord(data) ? Object.keys(data) : typeof data,
        },
        "Zalo phone sync event",
      )
      emit({
        act: String(content.act ?? ""),
        data: isRecord(data) ? data : {},
      })
    }
  }

  const onReplyFrame = (cmd: number, decoded: unknown) => {
    const layers = replyLayers(decoded)
    const reqId = layers
      .map((layer) => layer.reqId)
      .find((value) => typeof value === "string")
    let entry = typeof reqId === "string" ? pending.get(reqId) : undefined
    let key = reqId as string | undefined
    if (!entry) {
      // An answer without a recognisable id still settles the only request
      // waiting on that command.
      const waiting = [...pending.entries()].filter(
        ([, value]) => value.cmd === cmd,
      )
      if (waiting.length === 1) {
        ;[key, entry] = waiting[0] as [string, Pending]
      }
    }
    if (!(entry && key)) {
      logger.info(
        { cmd, keys: layers.map((layer) => Object.keys(layer)) },
        "Unmatched Zalo phone sync answer",
      )
      return
    }
    pending.delete(key)
    clearTimeout(entry.timer)
    entry.resolve(toReply(layers))
  }

  const onFrame = (frame: RawFrame) => {
    const isControl = frame.cmd === CONTROL_CMD && frame.subCmd === 0
    if (!(isControl || REPLY_CMDS.has(frame.cmd))) {
      return
    }
    frame
      .decode()
      .then((decoded) => {
        if (isControl) {
          onControlFrame(decoded)
        } else {
          onReplyFrame(frame.cmd, decoded)
        }
      })
      .catch((error: unknown) => {
        logger.warn(
          { err: error, cmd: frame.cmd },
          "Could not read a Zalo phone sync frame",
        )
      })
  }

  const events = listener as unknown as {
    on: (event: "raw_frame", handler: (frame: RawFrame) => void) => void
    off: (event: "raw_frame", handler: (frame: RawFrame) => void) => void
  }
  events.on("raw_frame", onFrame)

  return {
    request: (cmd, data, timeoutMs) =>
      new Promise<PhoneSyncReply>((resolve, reject) => {
        const reqId = `cbx_${cmd}_${Date.now()}_${nextId}`
        nextId += 1
        const timer = setTimeout(() => {
          pending.delete(reqId)
          reject(new Error(`Zalo did not answer command ${cmd}`))
        }, timeoutMs)
        pending.set(reqId, { cmd, resolve, reject, timer })
        try {
          listener.sendWs(
            { version: 1, cmd, subCmd: 0, data: { ...data, reqId } },
            false,
          )
        } catch (error) {
          pending.delete(reqId)
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error("Send failed"))
        }
      }),
    onEvent: (listenerFn) => {
      listeners.add(listenerFn)
      return () => {
        listeners.delete(listenerFn)
      }
    },
    takeTempKey: () => {
      const current = tempKey
      tempKey = null
      return current && Date.now() - current.at < TEMP_KEY_TTL_MS
        ? current.value
        : null
    },
    close: () => {
      events.off("raw_frame", onFrame)
      listeners.clear()
      for (const [key, entry] of pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error("The Zalo personal listener stopped"))
        pending.delete(key)
      }
    },
  }
}

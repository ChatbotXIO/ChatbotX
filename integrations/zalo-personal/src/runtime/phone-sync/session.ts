import { randomBytes } from "node:crypto"
import { logger } from "../../lib/logger"
import { BatchDecoder, downloadBatchFile, type SyncSessionKeys } from "./batch"
import type { Zproto, ZprotoKeyPair } from "./zproto"

/**
 * One request to the phone for data (Zalo's "sync v2", what Zalo Web runs
 * for "Đồng bộ tin nhắn"): this device sends its keys over the socket
 * (cmd 590), the user confirms on the phone, the phone uploads encrypted
 * batches and announces each one with an `upload_batch` control event, and
 * this device downloads and decrypts them. The session ends with cmd 591.
 */

export const PHONE_SYNC_CMD = {
  request: 590,
  dispose: 591,
  wakeUp: 592,
} as const

/** `transfer_status` values (Zalo's `MasterDeviceStatus`). */
export const PHONE_STATUS = {
  active: 1,
  idle: 2,
  waitingConfirm: 3,
  confirmed: 4,
  bypassConfirmed: 5,
  userReject: 6,
  userCancel: 7,
  busy: 8,
  lowStorage: 9,
  loggedOut: 10,
} as const

const DISPOSE_REASON = { userCancel: 0, success: 1, error: 2 } as const
/** The phone, as the device a request is addressed to. */
const MOBILE_DEVICE = 0
const SYNC_TYPE_FULL = 0
const REQUEST_TIMEOUT_MS = 10_000
const SHORT_REQUEST_TIMEOUT_MS = 3000
/** Zalo's own batch size for a transfer. */
const TRANSFER_BATCH_SIZE = 2000
/** Zalo's "no limit". */
export const NO_LIMIT = 2_147_483_647

/** An answer to a sync command. */
export type PhoneSyncReply = { code: number; message: string; data: unknown }

/** A `transfer_sync2` control event. */
export type PhoneSyncEvent = { act: string; data: Record<string, unknown> }

/** What the account's socket offers the sync (see `startZaloListener`). */
export type PhoneSyncChannel = {
  request: (
    cmd: number,
    data: Record<string, unknown>,
    timeoutMs: number,
  ) => Promise<PhoneSyncReply>
  onEvent: (listener: (event: PhoneSyncEvent) => void) => () => void
  /** The one-time key Zalo pushes when the QR login asked for a transfer. */
  takeTempKey: () => string | null
}

export type PhoneSyncQuery = {
  partition: string
  from: number
  to: number
  limit: number
}

export type PhoneSyncStatus =
  | "requested"
  | "waiting_confirm"
  | "confirmed"
  | "receiving"

export type PhoneSyncFailure =
  | "rejected"
  | "phone_busy"
  | "phone_low_storage"
  | "phone_logged_out"
  | "confirm_timeout"
  | "batch_timeout"
  | "request_failed"
  | "transfer_error"
  /** Downloading or writing a batch failed on our side; worth retrying. */
  | "local_error"
  | "aborted"

export class PhoneSyncError extends Error {
  readonly reason: PhoneSyncFailure

  constructor(
    reason: PhoneSyncFailure,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = "PhoneSyncError"
    this.reason = reason
  }
}

export type PhoneSyncTimeouts = {
  /** How long the user has to tap "Đồng bộ ngay" on the phone. */
  confirmMs: number
  /** Silence allowed between two batches while the phone is active. */
  batchMs: number
  /** How long an idle phone gets to wake up. */
  idleMs: number
}

export const DEFAULT_PHONE_SYNC_TIMEOUTS: PhoneSyncTimeouts = {
  confirmMs: 5 * 60 * 1000,
  batchMs: 60 * 1000,
  idleMs: 3 * 60 * 1000,
}

export type PhoneSyncBatch = {
  decoder: BatchDecoder
  file: Uint8Array
  batchType: number
}

type UploadBatch = {
  idx: number
  isLast: boolean
  err: number
  msgUrl: string
  batchType: number
}

const toNumber = (value: unknown): number =>
  typeof value === "number" ? value : Number(value ?? Number.NaN)

const readUploadBatch = (data: Record<string, unknown>): UploadBatch | null => {
  const idx = toNumber(data.idx)
  const batchType = toNumber(data.batchType)
  if (!(Number.isInteger(idx) && Number.isInteger(batchType))) {
    return null
  }
  return {
    idx,
    isLast: data.isLast === true || data.isLast === 1,
    err: toNumber(data.err) || 0,
    msgUrl: typeof data.msgUrl === "string" ? data.msgUrl : "",
    batchType,
  }
}

const FAILURE_BY_STATUS: Partial<Record<number, PhoneSyncFailure>> = {
  [PHONE_STATUS.userReject]: "rejected",
  [PHONE_STATUS.userCancel]: "rejected",
  [PHONE_STATUS.busy]: "phone_busy",
  [PHONE_STATUS.lowStorage]: "phone_low_storage",
  [PHONE_STATUS.loggedOut]: "phone_logged_out",
}

const syncIdAlphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

const newSyncId = (): string =>
  [...randomBytes(32)]
    .map((byte) => syncIdAlphabet[byte % syncIdAlphabet.length])
    .join("")

const toBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64")

export type PhoneSyncSessionInput = {
  channel: PhoneSyncChannel
  zproto: Zproto
  identity: ZprotoKeyPair
  type: "conversation" | "message"
  queries: PhoneSyncQuery[]
  deviceName: string
  /** Counts requests within one user-visible sync (Zalo's `ussidx`). */
  requestIndex: number
  onStatus?: (status: PhoneSyncStatus) => void
  /** Called for each batch, in order; the session waits for it. */
  onBatch: (batch: PhoneSyncBatch) => Promise<void>
  signal?: AbortSignal
  timeouts?: PhoneSyncTimeouts
}

/**
 * Runs one sync request to its end: resolves once every batch was handed to
 * `onBatch`, rejects with a `PhoneSyncError` when the phone refuses, stops
 * answering, or a batch cannot be read.
 */
export const runPhoneSyncSession = (
  input: PhoneSyncSessionInput,
): Promise<{ batches: number }> => {
  const timeouts = input.timeouts ?? DEFAULT_PHONE_SYNC_TIMEOUTS
  const syncId = newSyncId()
  const keys: SyncSessionKeys = {
    identity: input.identity,
    ephemeral: input.zproto.generateKeyPair(),
  }
  const decoder = new BatchDecoder(input.zproto, keys)
  const log = logger.child({ zaloSyncId: syncId, syncType: input.type })

  return new Promise((resolve, reject) => {
    const received = new Map<number, UploadBatch>()
    let nextIdx = 0
    let lastIdx: number | null = null
    let processing = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const dispose = (reason: number) => {
      input.channel
        .request(
          PHONE_SYNC_CMD.dispose,
          { data: { syncId, toDevice: MOBILE_DEVICE, reason } },
          SHORT_REQUEST_TIMEOUT_MS,
        )
        .catch((error: unknown) => {
          log.warn({ err: error }, "Ending a Zalo phone sync session failed")
        })
    }

    const finish = (error: PhoneSyncError | null) => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      unsubscribe()
      input.signal?.removeEventListener("abort", onAbort)
      if (error) {
        dispose(
          error.reason === "aborted"
            ? DISPOSE_REASON.userCancel
            : DISPOSE_REASON.error,
        )
        reject(error)
        return
      }
      dispose(DISPOSE_REASON.success)
      resolve({ batches: nextIdx })
    }

    // Times the phone's silence only: while a batch is being downloaded and
    // written the timer does not fire, and `drain` starts it again after.
    const wait = (ms: number, reason: PhoneSyncFailure) => {
      if (timer) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        timer = null
        if (processing) {
          return
        }
        finish(new PhoneSyncError(reason, `Zalo phone sync: ${reason}`))
      }, ms)
    }

    const isDone = () => lastIdx !== null && nextIdx > lastIdx

    // Batches are handled strictly in order: the first one carries the key.
    const drain = async () => {
      if (processing || settled) {
        return
      }
      processing = true
      try {
        let batch = received.get(nextIdx)
        while (batch && !settled) {
          if (batch.err) {
            throw new PhoneSyncError(
              "transfer_error",
              `Zalo phone sync batch ${batch.idx} failed: ${batch.err}`,
            )
          }
          const file = await downloadBatchFile(batch.msgUrl)
          await input.onBatch({ decoder, file, batchType: batch.batchType })
          received.delete(nextIdx)
          nextIdx += 1
          batch = received.get(nextIdx)
        }
        if (isDone()) {
          finish(null)
        }
      } catch (error) {
        finish(
          error instanceof PhoneSyncError
            ? error
            : new PhoneSyncError(
                "local_error",
                error instanceof Error ? error.message : "Unreadable batch",
                { cause: error },
              ),
        )
      } finally {
        processing = false
      }
      if (settled) {
        return
      }
      if (received.has(nextIdx)) {
        drain()
        return
      }
      wait(timeouts.batchMs, "batch_timeout")
    }

    const onStatus = (status: number) => {
      const failure = FAILURE_BY_STATUS[status]
      if (failure) {
        finish(new PhoneSyncError(failure, `Zalo phone sync: ${failure}`))
        return
      }
      switch (status) {
        case PHONE_STATUS.waitingConfirm:
          input.onStatus?.("waiting_confirm")
          wait(timeouts.confirmMs, "confirm_timeout")
          return
        case PHONE_STATUS.confirmed:
        case PHONE_STATUS.bypassConfirmed:
          input.onStatus?.("confirmed")
          wait(timeouts.batchMs, "batch_timeout")
          return
        case PHONE_STATUS.active:
          wait(timeouts.batchMs, "batch_timeout")
          return
        case PHONE_STATUS.idle:
          input.channel
            .request(
              PHONE_SYNC_CMD.wakeUp,
              { syncId, toDevice: MOBILE_DEVICE },
              SHORT_REQUEST_TIMEOUT_MS,
            )
            .catch((error: unknown) => {
              log.warn({ err: error }, "Waking the phone up failed")
            })
          wait(timeouts.idleMs, "batch_timeout")
          return
        default:
          return
      }
    }

    const onEvent = (event: PhoneSyncEvent) => {
      if (settled) {
        return
      }
      const { act, data } = event
      if (act === "transfer_status") {
        log.info({ status: data.status }, "Zalo phone sync status")
        onStatus(toNumber(data.status))
        return
      }
      if (act === "upload_batch") {
        if (data.syncId !== syncId) {
          log.info(
            { batchSyncId: data.syncId },
            "Zalo phone sync batch for another session ignored",
          )
          return
        }
        const batch = readUploadBatch(data)
        if (!batch || batch.idx < nextIdx || received.has(batch.idx)) {
          return
        }
        log.info(
          { idx: batch.idx, isLast: batch.isLast, err: batch.err },
          "Zalo phone sync batch announced",
        )
        input.onStatus?.("receiving")
        received.set(batch.idx, batch)
        if (batch.isLast) {
          lastIdx = batch.idx
        }
        wait(timeouts.batchMs, "batch_timeout")
        drain()
        return
      }
      if (
        act === "transfer_error" &&
        (!data.syncId || data.syncId === syncId)
      ) {
        log.warn({ data }, "Zalo reported a phone sync error")
        finish(
          new PhoneSyncError("transfer_error", "Zalo reported a sync error"),
        )
      }
    }

    const onAbort = () => {
      finish(new PhoneSyncError("aborted", "Zalo phone sync stopped"))
    }

    const unsubscribe = input.channel.onEvent(onEvent)
    if (input.signal?.aborted) {
      onAbort()
      return
    }
    input.signal?.addEventListener("abort", onAbort, { once: true })

    const tempKey = input.channel.takeTempKey()
    const request = {
      syncId,
      syncType: SYNC_TYPE_FULL,
      ek: toBase64(keys.ephemeral.publicKey),
      ik: toBase64(keys.identity.publicKey),
      toDevice: MOBILE_DEVICE,
      ...(tempKey ? { tempKey } : {}),
      deviceName: input.deviceName,
      req: {
        type: input.type,
        priority: 1,
        queries: input.queries,
        batchSize: TRANSFER_BATCH_SIZE,
      },
      ver: 1,
      ussidx: input.requestIndex,
    }
    input.onStatus?.("requested")
    wait(timeouts.confirmMs, "confirm_timeout")
    input.channel
      .request(PHONE_SYNC_CMD.request, { data: request }, REQUEST_TIMEOUT_MS)
      .then((reply) => {
        log.info(
          { code: reply.code, message: reply.message },
          "Zalo answered the phone sync request",
        )
        if (reply.code !== 0) {
          finish(
            new PhoneSyncError(
              "request_failed",
              `Zalo refused the sync request: ${reply.code} ${reply.message}`,
            ),
          )
        }
      })
      .catch((error: unknown) => {
        finish(
          new PhoneSyncError(
            "request_failed",
            error instanceof Error ? error.message : "Sync request failed",
          ),
        )
      })
  })
}

import {
  ChannelError,
  ChannelErrorCategory,
  type ContextEphemeralStore,
} from "@chatbotx.io/sdk"
import type { API } from "zca-js"
import { logger } from "./logger"

/**
 * Zalo Web uploads a video, a voice clip or any non-image file in two steps:
 * the HTTP upload answers with a `fileId`, and the file's URL arrives later as
 * a `file_done` event on the account's message socket. `zca-js` waits for that
 * event on the API that uploaded, but sends log in on their own API, which has
 * no socket: Zalo allows one socket per account, and the listener holds it.
 *
 * So the listener stores each `file_done` it sees in the integration's
 * ephemeral store, and the send path hands it to its own waiting upload.
 */

/** How long a relayed `file_done` waits for the send that uploaded it. */
export const UPLOAD_DONE_TTL_SECONDS = 10 * 60

/** How long a send waits for Zalo to confirm its file upload. */
export const UPLOAD_CONFIRM_TIMEOUT_MS = 90_000

export const UPLOAD_POLL_INTERVAL_MS = 1000

/** Ephemeral-store key of a `file_done` event: the listener writes, the send takes. */
export const uploadDoneKey = (fileId: string): string => `upload-done:${fileId}`

export type ZaloUploadDone = { fileId: string; fileUrl: string }

type UploadCallbacks = ReturnType<API["getContext"]>["uploadCallbacks"]

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * Hands every relayed `file_done` to the upload waiting for it. A callback
 * map is shared by every send of the process on this account, so a send may
 * resolve another send's upload: that is the right upload either way.
 */
const relayUploads = async (
  callbacks: UploadCallbacks,
  store: ContextEphemeralStore,
): Promise<void> => {
  for (const fileId of [...callbacks.keys()]) {
    const fileUrl = await store.take(uploadDoneKey(fileId))
    if (!fileUrl) {
      continue
    }
    const callback = callbacks.get(fileId)
    callbacks.delete(fileId)
    await callback?.({ fileId, fileUrl })
  }
}

const uploadTimeoutError = (timeoutMs: number): ChannelError =>
  new ChannelError(
    `Zalo did not confirm the file upload within ${Math.round(timeoutMs / 1000)}s. Sending a video, audio or file needs the account's Zalo listener to be connected.`,
    ChannelErrorCategory.UNKNOWN,
    { type: "zaloPersonalError" },
  )

/**
 * Runs `send` (a `sendMessage` with attachments) while relaying `file_done`
 * events to it, and fails it after `timeoutMs` instead of letting it hang:
 * `zca-js` never gives up on an upload whose event does not come.
 */
export const withUploadRelay = async <T>(input: {
  api: API
  store: ContextEphemeralStore | undefined
  send: () => Promise<T>
  timeoutMs?: number
  pollIntervalMs?: number
}): Promise<T> => {
  const timeoutMs = input.timeoutMs ?? UPLOAD_CONFIRM_TIMEOUT_MS
  const pollIntervalMs = input.pollIntervalMs ?? UPLOAD_POLL_INTERVAL_MS
  const callbacks = input.api.getContext().uploadCallbacks
  const deadline = Date.now() + timeoutMs
  const sending = input.send()
  const settled = sending.then(
    () => true,
    () => true,
  )
  while (true) {
    const done = await Promise.race([
      settled,
      sleep(pollIntervalMs).then(() => false),
    ])
    if (done) {
      return await sending
    }
    if (Date.now() >= deadline) {
      throw uploadTimeoutError(timeoutMs)
    }
    if (!input.store) {
      continue
    }
    try {
      await relayUploads(callbacks, input.store)
    } catch (error) {
      logger.warn({ err: error }, "Relaying a Zalo file upload failed")
    }
  }
}

import { ChannelError, type ContextEphemeralStore } from "@chatbotx.io/sdk"
import { describe, expect, it } from "vitest"
import type { API } from "zca-js"
import {
  uploadDoneKey,
  withUploadRelay,
  type ZaloUploadDone,
} from "../src/lib/upload-relay"

type UploadCallback = (data: ZaloUploadDone) => void

/**
 * The send API as `zca-js` builds it for a send: it registers a callback per
 * uploaded file and resolves only when that callback runs. It has no socket,
 * so nothing but the relay ever runs it.
 */
const makeSendApi = () => {
  const uploadCallbacks = new Map<string, UploadCallback>()
  const api = {
    getContext: () => ({ uploadCallbacks }),
  } as unknown as API
  const uploadFile = (fileId: string) =>
    new Promise<ZaloUploadDone>((resolve) => {
      uploadCallbacks.set(fileId, resolve)
    })
  return { api, uploadCallbacks, uploadFile }
}

/** The integration's ephemeral store, shared by the listener and the send. */
const makeStore = () => {
  const values = new Map<string, string>()
  const store: ContextEphemeralStore = {
    put: (key, value) => {
      values.set(key, value)
      return Promise.resolve()
    },
    take: (key) => {
      const value = values.get(key) ?? null
      values.delete(key)
      return Promise.resolve(value)
    },
  }
  return { store, values }
}

const fast = { timeoutMs: 200, pollIntervalMs: 5 }

describe("withUploadRelay", () => {
  it("hands the listener's file_done to the send waiting on that upload", async () => {
    const { api, uploadCallbacks, uploadFile } = makeSendApi()
    const { store } = makeStore()
    const sending = withUploadRelay({
      api,
      store,
      send: () => uploadFile("f1"),
      ...fast,
    })
    // The listener (another process) sees Zalo's file_done after the upload.
    await store.put(uploadDoneKey("f1"), "https://zalo.test/f1", 600)

    await expect(sending).resolves.toEqual({
      fileId: "f1",
      fileUrl: "https://zalo.test/f1",
    })
    expect(uploadCallbacks.size).toBe(0)
  })

  it("relays a file_done that arrived before the send polled", async () => {
    const { api, uploadFile } = makeSendApi()
    const { store } = makeStore()
    await store.put(uploadDoneKey("f1"), "https://zalo.test/f1", 600)

    await expect(
      withUploadRelay({ api, store, send: () => uploadFile("f1"), ...fast }),
    ).resolves.toMatchObject({ fileUrl: "https://zalo.test/f1" })
  })

  it("leaves another account's or another file's event alone", async () => {
    const { api, uploadFile } = makeSendApi()
    const { store, values } = makeStore()
    await store.put(uploadDoneKey("other"), "https://zalo.test/other", 600)

    await expect(
      withUploadRelay({ api, store, send: () => uploadFile("f1"), ...fast }),
    ).rejects.toBeInstanceOf(ChannelError)
    expect(values.has(uploadDoneKey("other"))).toBe(true)
  })

  it("fails with a clear error instead of hanging when no file_done comes", async () => {
    const { api, uploadFile } = makeSendApi()
    const { store } = makeStore()

    const error = await withUploadRelay({
      api,
      store,
      send: () => uploadFile("f1"),
      ...fast,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).isRetryable).toBe(false)
    expect((error as ChannelError).message).toContain("listener")
  })

  it("times out without an ephemeral store", async () => {
    const { api, uploadFile } = makeSendApi()
    await expect(
      withUploadRelay({
        api,
        store: undefined,
        send: () => uploadFile("f1"),
        ...fast,
      }),
    ).rejects.toBeInstanceOf(ChannelError)
  })

  it("returns a send that needs no relay (images) as is", async () => {
    const { api } = makeSendApi()
    const { store } = makeStore()
    await expect(
      withUploadRelay({
        api,
        store,
        send: () => Promise.resolve("sent"),
        ...fast,
      }),
    ).resolves.toBe("sent")
  })

  it("passes the send's own error through", async () => {
    const { api } = makeSendApi()
    const { store } = makeStore()
    const failure = new Error("Zalo refused")
    await expect(
      withUploadRelay({
        api,
        store,
        send: () => Promise.reject(failure),
        ...fast,
      }),
    ).rejects.toBe(failure)
  })
})

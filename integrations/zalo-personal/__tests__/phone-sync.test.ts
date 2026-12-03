// biome-ignore-all lint/suspicious/noBitwiseOperators: writes protobuf varints and field tags
import { EventEmitter } from "node:events"
import { zstdCompressSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"
import { isJxlUrl, toJpgUrl } from "../src/lib/media-url"
import { BatchDecoder, SYNC_BATCH_TYPE } from "../src/runtime/phone-sync/batch"
import { createPhoneSyncChannel } from "../src/runtime/phone-sync/channel"
import { toPhoneSyncPayload } from "../src/runtime/phone-sync/convert"
import { resolveGlobalIds } from "../src/runtime/phone-sync/ids"
import { createPhoneSyncClient } from "../src/runtime/phone-sync/index"
import type { SyncMessage } from "../src/runtime/phone-sync/proto"
import {
  PHONE_STATUS,
  PHONE_SYNC_CMD,
  type PhoneSyncChannel,
  PhoneSyncError,
  type PhoneSyncEvent,
  runPhoneSyncSession,
} from "../src/runtime/phone-sync/session"
import {
  loadZproto,
  type ZprotoKeyPair,
} from "../src/runtime/phone-sync/zproto"

// The SSRF-vetted GET resolves DNS for real: here it goes to the stubbed fetch.
const guardedGet = vi.hoisted(() =>
  vi.fn(async (input: { start: string; fail: (failure: string) => Error }) => ({
    finalUrl: input.start,
    response: await fetch(input.start),
  })),
)
vi.mock("@chatbotx.io/business/net/guarded-get", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guardedGet,
}))

// --- a tiny protobuf writer, to play the phone's side -----------------------

const varint = (value: bigint | number): number[] => {
  let rest = BigInt(value)
  const bytes: number[] = []
  do {
    let byte = Number(rest & 0x7fn)
    rest >>= 7n
    if (rest > 0n) {
      byte |= 0x80
    }
    bytes.push(byte)
  } while (rest > 0n)
  return bytes
}

const field = {
  varint: (number: number, value: bigint | number) => [
    ...varint(number << 3),
    ...varint(value),
  ],
  bytes: (number: number, value: Uint8Array | number[]) => [
    ...varint((number << 3) | 2),
    ...varint(value.length),
    ...value,
  ],
  string: (number: number, value: string) =>
    field.bytes(number, [...new TextEncoder().encode(value)]),
}

const conversationChunk = (
  conversations: { convId: string; convType: number; lastTs: number }[],
) =>
  new Uint8Array([
    ...field.varint(1, 1),
    ...conversations.flatMap((conversation) =>
      field.bytes(2, [
        ...field.string(1, conversation.convId),
        ...field.varint(2, conversation.convType),
        ...field.varint(4, conversation.lastTs),
        ...field.string(5, "9000"),
      ]),
    ),
  ])

const messageChunk = (
  partitions: {
    id: string
    messages: {
      senderId: string
      globalId: string
      msgType: number
      ts: number
      content: string
      attach?: { title: string; href: string; params: string }
    }[]
  }[],
) =>
  new Uint8Array([
    ...field.varint(1, 1),
    ...partitions.flatMap((partition) =>
      field.bytes(2, [
        ...field.string(1, partition.id),
        ...partition.messages.flatMap((message) =>
          field.bytes(2, [
            ...field.string(1, message.senderId),
            ...field.varint(2, 77),
            ...field.varint(4, message.msgType),
            ...field.varint(5, message.ts),
            ...field.string(6, message.globalId),
            ...field.string(7, message.content),
            ...(message.attach
              ? field.bytes(8, [
                  ...field.bytes(1, [
                    ...field.string(5, message.attach.title),
                    ...field.string(6, message.attach.href),
                    ...field.string(4, message.attach.params),
                  ]),
                ])
              : []),
          ]),
        ),
      ]),
    ),
  ])

const batchFile = (chunks: Uint8Array[]) => {
  const parts = chunks.flatMap((chunk) => {
    const length = Buffer.alloc(4)
    length.writeUInt32LE(chunk.length)
    return [length, Buffer.from(chunk)]
  })
  return new Uint8Array(Buffer.concat(parts))
}

/** The phone: encrypts a session's batches for this device's keys. */
const phoneFor = async (receiver: {
  identity: ZprotoKeyPair
  ephemeralPublic: Uint8Array
}) => {
  const zproto = await loadZproto()
  const identity = zproto.generateKeyPair()
  let sessionRecord: Uint8Array | null = null
  return {
    metadataBatch: (payload: Uint8Array) => {
      const cipher = zproto.createMetadataCipher({
        plaintext: new Uint8Array(zstdCompressSync(payload)),
        senderIdentity: identity,
        receiverIdentityPublic: receiver.identity.publicKey,
        receiverEphemeralPublic: receiver.ephemeralPublic,
      })
      sessionRecord = cipher.sessionRecord
      return batchFile([cipher.ciphertext])
    },
    messageBatch: (payload: Uint8Array) =>
      batchFile([
        zproto.encryptMessage(
          new Uint8Array(zstdCompressSync(payload)),
          sessionRecord as Uint8Array,
        ),
      ]),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("zproto (Zalo's sync crypto)", () => {
  it("decrypts what the phone side encrypts", async () => {
    const zproto = await loadZproto()
    const identity = zproto.generateKeyPair()
    const ephemeral = zproto.generateKeyPair()
    expect(identity.publicKey).toHaveLength(33)
    const phone = await phoneFor({
      identity,
      ephemeralPublic: ephemeral.publicKey,
    })
    const decoder = new BatchDecoder(zproto, { identity, ephemeral })

    const conversations = decoder.conversations(
      phone.metadataBatch(
        conversationChunk([
          { convId: "G1", convType: 1, lastTs: 1_700_000_000_000 },
          { convId: "G2", convType: 2, lastTs: 1_700_000_000_001 },
        ]),
      ),
      SYNC_BATCH_TYPE.metadataEmbedded,
    )
    expect(conversations).toEqual([
      expect.objectContaining({ convId: "G1", convType: 1 }),
      expect.objectContaining({ convId: "G2", convType: 2 }),
    ])
    expect(conversations[0]?.lastTs).toBe(1_700_000_000_000)

    const partitions = decoder.partitions(
      phone.messageBatch(
        messageChunk([
          {
            id: "oneone/G1",
            messages: [
              {
                senderId: "G1",
                globalId: "8410199117475",
                msgType: 0,
                ts: 1_700_000_000_500,
                content: "xin chào",
              },
            ],
          },
        ]),
      ),
      SYNC_BATCH_TYPE.message,
    )
    expect(partitions).toEqual([
      {
        id: "oneone/G1",
        messages: [
          expect.objectContaining({
            senderId: "G1",
            globalId: "8410199117475",
            content: "xin chào",
            timestamp: 1_700_000_000_500,
          }),
        ],
      },
    ])
  })

  it("refuses a message batch that arrives before its key", async () => {
    const zproto = await loadZproto()
    const decoder = new BatchDecoder(zproto, {
      identity: zproto.generateKeyPair(),
      ephemeral: zproto.generateKeyPair(),
    })
    expect(() =>
      decoder.partitions(
        batchFile([new Uint8Array([1, 2, 3])]),
        SYNC_BATCH_TYPE.message,
      ),
    ).toThrow("before its key")
  })
})

describe("toPhoneSyncPayload", () => {
  const peer = { globalId: "G1", uid: "1234" }
  const message = (overrides: Partial<SyncMessage>): SyncMessage => ({
    senderId: "G1",
    clientId: "77",
    msgStatus: 0,
    msgType: 0,
    timestamp: 1_700_000_000_000,
    globalId: "555",
    content: "hi",
    attachs: [],
    quote: null,
    ...overrides,
  })

  it("names the chat by uid and tells incoming from outgoing", () => {
    expect(toPhoneSyncPayload(message({}), peer)).toEqual({
      kind: "message",
      msgId: "555",
      cliMsgId: "77",
      threadId: "1234",
      fromSelf: false,
      senderName: null,
      ts: 1_700_000_000_000,
      msgType: "webchat",
      content: "hi",
    })
    expect(
      toPhoneSyncPayload(message({ senderId: "OWNER" }), peer)?.fromSelf,
    ).toBe(true)
  })

  it("passes a photo on in the live socket's shape", () => {
    const payload = toPhoneSyncPayload(
      message({
        msgType: 3,
        content: "",
        attachs: [
          {
            type: "",
            extInfo: "",
            action: "",
            params: '{"hd":"https://p.zdn.vn/jxl/a.jxl"}',
            title: "",
            href: "https://p.zdn.vn/jxl/a.jxl",
            thumb: "https://p.zdn.vn/jxl/t.jxl",
            description: "",
            catId: 0,
            id: 0,
            childNumber: 0,
          },
        ],
      }),
      peer,
    )
    expect(payload?.msgType).toBe("chat.photo")
    expect(payload?.content).toEqual(
      expect.objectContaining({
        href: "https://p.zdn.vn/jxl/a.jxl",
        params: '{"hd":"https://p.zdn.vn/jxl/a.jxl"}',
      }),
    )
  })

  it("leaves out recalls and types Zalo Web does not show", () => {
    expect(toPhoneSyncPayload(message({ msgType: 36 }), peer)).toBeNull()
    expect(toPhoneSyncPayload(message({ msgType: 999 }), peer)).toBeNull()
  })
})

describe("toJpgUrl", () => {
  it("swaps a JPEG XL photo link for its JPEG twin", () => {
    const url = "https://photo-stal-25.zdn.vn/gr/jxl/9400/2aObo.jxl?jxlstatus=1"
    expect(isJxlUrl(url)).toBe(true)
    expect(toJpgUrl(url)).toBe(
      "https://photo-stal-25.zdn.vn/gr/jpg/9400/2aObo.jpg",
    )
  })

  it("leaves other links alone", () => {
    expect(toJpgUrl("https://f.zdn.vn/file/a.pdf")).toBe(
      "https://f.zdn.vn/file/a.pdf",
    )
  })
})

describe("resolveGlobalIds", () => {
  it("asks Zalo in batches and reads its `data` map", async () => {
    const calls: string[][] = []
    const api = {
      zpwServiceMap: { profile: ["https://tt-profile-wpa.chat.zalo.me"] },
      custom(name: string, handler: (input: unknown) => unknown) {
        ;(this as Record<string, unknown>)[name] = (props: {
          globalIds: string[]
        }) => {
          calls.push(props.globalIds)
          return handler({
            props,
            utils: {
              encodeAES: (value: string) => value,
              makeURL: (url: string) => url,
              request: async () => props.globalIds,
              resolve: async (ids: string[]) => ({
                data: Object.fromEntries(
                  ids
                    .filter((id) => id !== "UNKNOWN")
                    .map((id) => [id, `uid-${id}`]),
                ),
              }),
            },
          })
        }
      },
    }
    const ids = Array.from({ length: 150 }, (_, index) => `G${index}`)
    const mapping = await resolveGlobalIds(api as never, [
      ...ids,
      "UNKNOWN",
      "G0",
    ])
    expect(calls.map((batch) => batch.length)).toEqual([100, 51])
    expect(mapping.get("G149")).toBe("uid-G149")
    expect(mapping.has("UNKNOWN")).toBe(false)
  })
})

describe("createPhoneSyncChannel", () => {
  const fakeListener = () => {
    const emitter = new EventEmitter()
    const sent: { cmd: number; data: Record<string, unknown> }[] = []
    const listener = Object.assign(emitter, {
      sendWs: (payload: { cmd: number; data: Record<string, unknown> }) => {
        sent.push(payload)
      },
    })
    const frame = (cmd: number, decoded: unknown) =>
      emitter.emit("raw_frame", {
        cmd,
        subCmd: 0,
        decode: async () => decoded,
      })
    return { listener, sent, frame }
  }

  it("matches an answer to its request by reqId", async () => {
    const { listener, sent, frame } = fakeListener()
    const channel = createPhoneSyncChannel(listener as never)
    const reply = channel.request(590, { data: { syncId: "s" } }, 1000)
    const reqId = sent[0]?.data.reqId
    frame(590, {
      data: { error_code: 0, error_message: "Success", data: { reqId } },
    })
    await expect(reply).resolves.toEqual(
      expect.objectContaining({ code: 0, message: "Success" }),
    )
    channel.close()
  })

  it("hands transfer_sync2 controls to listeners and keeps the login key", async () => {
    const { listener, frame } = fakeListener()
    const channel = createPhoneSyncChannel(listener as never)
    const events: PhoneSyncEvent[] = []
    channel.onEvent((event) => events.push(event))
    frame(601, {
      data: {
        controls: [
          { content: { act_type: "file_done", act: "x", data: "{}" } },
          {
            content: {
              act_type: "transfer_sync2",
              act: "transfer_status",
              data: JSON.stringify({ status: 3, fromDevice: 0 }),
            },
          },
          {
            content: {
              act_type: "transfer_sync2",
              act: "transfer_after_login",
              data: { temp_key: "TK", pc: 0 },
            },
          },
        ],
      },
    })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events[0]).toEqual({
      act: "transfer_status",
      data: { status: 3, fromDevice: 0 },
    })
    expect(channel.takeTempKey()).toBe("TK")
    expect(channel.takeTempKey()).toBeNull()
    channel.close()
  })

  it("rejects waiting requests when the listener stops", async () => {
    const { listener } = fakeListener()
    const channel = createPhoneSyncChannel(listener as never)
    const reply = channel.request(590, {}, 10_000)
    channel.close()
    await expect(reply).rejects.toThrow("stopped")
  })
})

describe("runPhoneSyncSession", () => {
  const setup = async () => {
    const zproto = await loadZproto()
    const identity = zproto.generateKeyPair()
    const listeners = new Set<(event: PhoneSyncEvent) => void>()
    const requests: { cmd: number; data: Record<string, unknown> }[] = []
    const channel: PhoneSyncChannel = {
      request: (cmd, data) => {
        requests.push({ cmd, data })
        return Promise.resolve({ code: 0, message: "", data: null })
      },
      onEvent: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      takeTempKey: () => null,
    }
    const push = (act: string, data: Record<string, unknown>) => {
      for (const listener of listeners) {
        listener({ act, data })
      }
    }
    const files = new Map<string, Uint8Array>()
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const file = files.get(url)
        return Promise.resolve(
          file
            ? new Response(file, { status: 200 })
            : new Response("", { status: 404 }),
        )
      }),
    )
    return { zproto, identity, channel, push, requests, files, listeners }
  }

  /** The request the session sent: its sync id and ephemeral key. */
  const sentRequest = (
    requests: { cmd: number; data: Record<string, unknown> }[],
  ) => {
    const request = requests.find(
      (entry) => entry.cmd === PHONE_SYNC_CMD.request,
    )
    const data = request?.data.data as {
      syncId: string
      ek: string
      ik: string
    }
    return {
      syncId: data.syncId,
      ephemeralPublic: new Uint8Array(Buffer.from(data.ek, "base64")),
    }
  }

  it("walks the phone's statuses and hands batches over in order", async () => {
    const { zproto, identity, channel, push, requests, files } = await setup()
    const statuses: string[] = []
    const received: string[][] = []
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "conversation",
      queries: [{ partition: "", from: 0, to: 1, limit: 10 }],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onStatus: (status) => statuses.push(status),
      onBatch: ({ decoder, file, batchType }) => {
        received.push(
          decoder.conversations(file, batchType).map((c) => c.convId),
        )
        return Promise.resolve()
      },
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const { syncId, ephemeralPublic } = sentRequest(requests)
    const phone = await phoneFor({ identity, ephemeralPublic })
    files.set(
      "https://f.zdn.vn/0",
      phone.metadataBatch(
        conversationChunk([{ convId: "A", convType: 1, lastTs: 5 }]),
      ),
    )
    files.set(
      "https://f.zdn.vn/1",
      phone.messageBatch(
        conversationChunk([{ convId: "B", convType: 1, lastTs: 6 }]),
      ),
    )

    push("transfer_status", { status: PHONE_STATUS.waitingConfirm })
    push("transfer_status", { status: PHONE_STATUS.confirmed })
    push("upload_batch", { syncId: "someone-else", idx: 0, batchType: 2 })
    // The second batch announced first: it waits for the key batch.
    push("upload_batch", {
      syncId,
      idx: 1,
      isLast: true,
      msgUrl: "https://f.zdn.vn/1",
      batchType: SYNC_BATCH_TYPE.message,
    })
    push("upload_batch", {
      syncId,
      idx: 0,
      isLast: false,
      msgUrl: "https://f.zdn.vn/0",
      batchType: SYNC_BATCH_TYPE.metadataEmbedded,
    })

    await expect(done).resolves.toEqual({ batches: 2 })
    expect(received).toEqual([["A"], ["B"]])
    // "receiving" repeats per batch; the worker writes a step once.
    expect([...new Set(statuses)]).toEqual([
      "requested",
      "waiting_confirm",
      "confirmed",
      "receiving",
    ])
    expect(requests.at(-1)).toEqual({
      cmd: PHONE_SYNC_CMD.dispose,
      data: { data: { syncId, toDevice: 0, reason: 1 } },
    })
  })

  it("fails with the phone's reason when the user cancels", async () => {
    const { zproto, identity, channel, push, requests } = await setup()
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "conversation",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: async () => undefined,
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    push("transfer_status", { status: PHONE_STATUS.userReject })
    await expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "rejected" }),
    )
    await expect(done).rejects.toBeInstanceOf(PhoneSyncError)
    expect(requests.at(-1)?.cmd).toBe(PHONE_SYNC_CMD.dispose)
  })

  it("gives up when nobody confirms on the phone in time", async () => {
    vi.useFakeTimers()
    const { zproto, identity, channel, push } = await setup()
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "conversation",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: async () => undefined,
      timeouts: { confirmMs: 1000, batchMs: 1000, idleMs: 1000 },
    })
    const failure = expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "confirm_timeout" }),
    )
    push("transfer_status", { status: PHONE_STATUS.waitingConfirm })
    await vi.advanceTimersByTimeAsync(1001)
    await failure
  })

  const quickTimeouts = { confirmMs: 1000, batchMs: 1000, idleMs: 1000 }

  const announce = (
    push: (act: string, data: Record<string, unknown>) => void,
    syncId: string,
    idx: number,
    isLast: boolean,
  ) =>
    push("upload_batch", {
      syncId,
      idx,
      isLast,
      msgUrl: `https://f.zdn.vn/${idx}`,
      batchType: SYNC_BATCH_TYPE.message,
    })

  it("does not time out while a slow batch is still being written", async () => {
    vi.useFakeTimers()
    const { zproto, identity, channel, push, requests, files } = await setup()
    files.set("https://f.zdn.vn/0", new Uint8Array([1]))
    files.set("https://f.zdn.vn/1", new Uint8Array([1]))
    let releaseSlowBatch: () => void = () => undefined
    const slowBatch = new Promise<void>((resolve) => {
      releaseSlowBatch = resolve
    })
    let calls = 0
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "message",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: () => {
        calls += 1
        return calls === 1 ? slowBatch : Promise.resolve()
      },
      timeouts: quickTimeouts,
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const { syncId } = sentRequest(requests)
    push("transfer_status", { status: PHONE_STATUS.confirmed })
    announce(push, syncId, 0, false)
    announce(push, syncId, 1, true)
    // Writing batch 0 takes far longer than the phone's silence allowance.
    await vi.advanceTimersByTimeAsync(5000)
    releaseSlowBatch()
    await expect(done).resolves.toEqual({ batches: 2 })
  })

  it("still times out when the phone goes silent with nothing left to write", async () => {
    vi.useFakeTimers()
    const { zproto, identity, channel, push, requests, files } = await setup()
    files.set("https://f.zdn.vn/0", new Uint8Array([1]))
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "message",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: async () => undefined,
      timeouts: quickTimeouts,
    })
    const failure = expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "batch_timeout" }),
    )
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const { syncId } = sentRequest(requests)
    push("transfer_status", { status: PHONE_STATUS.confirmed })
    announce(push, syncId, 0, false)
    await vi.advanceTimersByTimeAsync(1001)
    await failure
  })

  it("reports a failed write as our own error, not the phone's", async () => {
    const { zproto, identity, channel, push, requests, files } = await setup()
    files.set("https://f.zdn.vn/0", new Uint8Array([1]))
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "message",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: () => Promise.reject(new Error("deadlock detected")),
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const { syncId } = sentRequest(requests)
    announce(push, syncId, 0, true)
    await expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "local_error" }),
    )
  })

  it("downloads batches through the SSRF guard and never retries a refused address", async () => {
    const { zproto, identity, channel, push, requests } = await setup()
    guardedGet.mockClear()
    guardedGet.mockImplementationOnce((input) => {
      throw input.fail("blocked")
    })
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "message",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: async () => undefined,
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const { syncId } = sentRequest(requests)
    announce(push, syncId, 0, true)
    await expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "local_error" }),
    )
    expect(guardedGet).toHaveBeenCalledTimes(1)
  })

  it("leaves the owner's own My Cloud chat out of the conversation list", async () => {
    const { channel, push, requests, files } = await setup()
    const api = {
      getOwnId: () => "uid-SELF",
      zpwServiceMap: { profile: ["https://tt-profile-wpa.chat.zalo.me"] },
      custom(name: string, handler: (input: unknown) => unknown) {
        ;(this as Record<string, unknown>)[name] = (props: {
          globalIds: string[]
        }) =>
          handler({
            props,
            utils: {
              encodeAES: (value: string) => value,
              makeURL: (url: string) => url,
              request: async () => props.globalIds,
              resolve: async (ids: string[]) => ({
                data: Object.fromEntries(ids.map((id) => [id, `uid-${id}`])),
              }),
            },
          })
      },
    }
    const client = createPhoneSyncClient({ channel, api: api as never })
    const listed = client.listConversations({ fromTs: 0, toTs: 100 })

    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const request = requests[0]?.data.data as {
      syncId: string
      ek: string
      ik: string
    }
    const phone = await phoneFor({
      identity: {
        publicKey: new Uint8Array(Buffer.from(request.ik, "base64")),
      } as ZprotoKeyPair,
      ephemeralPublic: new Uint8Array(Buffer.from(request.ek, "base64")),
    })
    files.set(
      "https://f.zdn.vn/0",
      phone.metadataBatch(
        conversationChunk([
          { convId: "FRIEND", convType: 1, lastTs: 5 },
          { convId: "SELF", convType: 1, lastTs: 6 },
        ]),
      ),
    )
    push("upload_batch", {
      syncId: request.syncId,
      idx: 0,
      isLast: true,
      msgUrl: "https://f.zdn.vn/0",
      batchType: SYNC_BATCH_TYPE.metadataEmbedded,
    })

    await expect(listed).resolves.toEqual({
      conversations: [{ globalId: "FRIEND", uid: "uid-FRIEND", lastTs: 5 }],
      unresolved: 0,
    })
  })

  it("wakes an idle phone up instead of failing at once", async () => {
    const { zproto, identity, channel, push, requests } = await setup()
    const controller = new AbortController()
    const done = runPhoneSyncSession({
      channel,
      zproto,
      identity,
      type: "conversation",
      queries: [],
      deviceName: "ChatbotX",
      requestIndex: 1,
      onBatch: async () => undefined,
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    push("transfer_status", { status: PHONE_STATUS.idle })
    expect(requests.at(-1)?.cmd).toBe(PHONE_SYNC_CMD.wakeUp)
    controller.abort()
    await expect(done).rejects.toEqual(
      expect.objectContaining({ reason: "aborted" }),
    )
  })
})

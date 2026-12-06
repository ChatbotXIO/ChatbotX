import uWS from "uWebSockets.js"
import net from "node:net"
import {
  AUDIOCODES_BASE_SESSION_PARAMS,
  AUDIOCODES_COLLECT_SESSION_PARAMS,
  audiocodesMessage,
  cacheConnections,
  createRedisConnection,
  type Redis,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { createRealtimeGateway } from "../src/gateway"
import { createVoiceAudioCodesSocket } from "../src/voice-audiocodes-socket"
import { testGatewayOptions } from "./helpers/gateway-options"

/**
 * These suites need a real Redis. The test preset points `REDIS_URL` at port 1
 * (never listening), so they skip themselves under plain `pnpm test`, as the
 * `packages/redis` integration tests do.
 */
const hasRealRedis = (() => {
  const url = process.env.REDIS_URL
  if (!url) {
    return false
  }
  try {
    return new URL(url).port !== "1"
  } catch {
    return false
  }
})()
const describeWithRedis = describe.skipIf(!hasRealRedis)

const IO_WAIT = { timeout: 10_000 } as const
const HTTP_STATUS_LINE = /^HTTP\/1\.1 (\d{3})/

/** Lowercase hex SHA-256 with Web Crypto, as `hashToken` in business does. */
const webCryptoSha256Hex = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  )
  return Buffer.from(digest).toString("hex")
}

const delay = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

type Client = {
  socket: WebSocket
  messages: string[]
  closed: Promise<{ code: number }>
}

const connect = async (
  port: number,
  conversationId: string,
  token: string,
): Promise<Client> => {
  const messages: string[] = []
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/voice/audiocodes/${conversationId}`,
    { headers: { authorization: `Bearer ${token}` } } as never,
  )
  const closed = Promise.withResolvers<{ code: number }>()
  const opened = Promise.withResolvers<void>()
  socket.onmessage = (event) => messages.push(event.data as string)
  socket.onopen = () => opened.resolve()
  socket.onerror = () => opened.reject(new Error("socket errored"))
  socket.onclose = (event) => closed.resolve({ code: event.code })
  await opened.promise
  return { closed: closed.promise, messages, socket }
}

/** Raw upgrade request so the rejecting status code can be asserted. */
const requestUpgrade = (
  port: number,
  path: string,
  authorization?: string,
): Promise<number> => {
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  const socket = net.connect(port, "127.0.0.1", () => {
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        "Host: 127.0.0.1",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        ...(authorization ? [`Authorization: ${authorization}`] : []),
        "",
        "",
      ].join("\r\n"),
    )
  })
  let buffer = ""
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8")
    if (!buffer.includes("\r\n")) {
      return
    }
    const match = HTTP_STATUS_LINE.exec(buffer)
    socket.destroy()
    if (!match?.[1]) {
      reject(new Error(`Unexpected response: ${buffer}`))
      return
    }
    resolve(Number(match[1]))
  })
  socket.on("error", reject)
  return promise
}

const activitiesOf = (frame: string | undefined) =>
  (JSON.parse(frame ?? "{}") as { activities: Record<string, unknown>[] })
    .activities

const baseConfigActivities = (collect: boolean) => [
  expect.objectContaining({
    type: "event",
    name: "config",
    sessionParams: {
      ...AUDIOCODES_BASE_SESSION_PARAMS,
      ...(collect ? AUDIOCODES_COLLECT_SESSION_PARAMS : {}),
    },
  }),
]

describeWithRedis("AudioCodes outgoing socket (live uWS + Redis)", () => {
  let cache: Redis
  let app: uWS.TemplatedApp
  let listenSocket: uWS.us_listen_socket | undefined
  let voiceSocket: { close: () => Promise<void> }
  let subscriber: Redis
  let port: number
  const clients: Client[] = []
  const conversationIds: string[] = []

  const openConversation = async (
    token = `cbx_voice_${crypto.randomUUID()}`,
  ) => {
    const conversationId = crypto.randomUUID()
    conversationIds.push(conversationId)
    await voiceAudioCodesLink.openConversation(conversationId, {
      tokenHash: await webCryptoSha256Hex(token),
      workspaceId: "1",
    })
    return { conversationId, token }
  }

  const track = async (client: Promise<Client>): Promise<Client> => {
    const resolved = await client
    clients.push(resolved)
    return resolved
  }

  beforeAll(async () => {
    cache = await cacheConnections.useExisting()
    subscriber = cache.duplicate()
    app = uWS.App()
    voiceSocket = createVoiceAudioCodesSocket({ app, subscriber })
    const { promise, resolve, reject } = Promise.withResolvers<number>()
    app.listen("127.0.0.1", 0, (socket) => {
      if (!socket) {
        reject(new Error("listen failed"))
        return
      }
      listenSocket = socket
      resolve(uWS.us_socket_local_port(socket))
    })
    port = await promise
  })

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.socket.close()
    }
    for (const conversationId of conversationIds.splice(0)) {
      await voiceAudioCodesLink.closeConversation(conversationId)
      await voiceCallSessionStore.end(conversationId)
    }
  })

  afterAll(async () => {
    if (listenSocket) {
      uWS.us_listen_socket_close(listenSocket)
    }
    app.close()
    await voiceSocket.close()
    subscriber.disconnect()
    await cacheConnections.destroy()
  })

  test("rejects an unknown conversation and a wrong bearer", async () => {
    const { conversationId, token } = await openConversation()

    expect(
      await requestUpgrade(
        port,
        `/voice/audiocodes/${crypto.randomUUID()}`,
        `Bearer ${token}`,
      ),
    ).toBe(404)
    expect(
      await requestUpgrade(
        port,
        `/voice/audiocodes/${conversationId}`,
        "Bearer cbx_voice_wrong",
      ),
    ).toBe(401)
    expect(
      await requestUpgrade(port, `/voice/audiocodes/${conversationId}`),
    ).toBe(401)
    expect(
      await requestUpgrade(port, "/voice/audiocodes/a%3Fb", `Bearer ${token}`),
    ).toBe(404)
  })

  test("the bearer hash matches hashToken from business", async () => {
    const token = "cbx_voice_known-token-value"
    expect(await webCryptoSha256Hex(token)).toBe(
      "0539f0238a6289ab85a256d618a7c1d679991ea4079a95493ae611d4a1c1946a",
    )
    const { conversationId } = await openConversation(token)

    const client = await track(connect(port, conversationId, token))

    await vi.waitFor(() => expect(client.messages).toHaveLength(1), IO_WAIT)
    expect(activitiesOf(client.messages[0])).toEqual(
      baseConfigActivities(false),
    )
  })

  test("first frame is the base config; frames pushed before connect follow in order", async () => {
    const { conversationId, token } = await openConversation()
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("p-1", "one"),
    ])
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("p-2", "two"),
    ])

    const client = await track(connect(port, conversationId, token))

    await vi.waitFor(() => expect(client.messages).toHaveLength(3), IO_WAIT)
    expect(activitiesOf(client.messages[0])).toEqual(
      baseConfigActivities(false),
    )
    expect(activitiesOf(client.messages[1])).toEqual([
      expect.objectContaining({ id: "p-1", text: "one", type: "message" }),
    ])
    expect(activitiesOf(client.messages[2])).toEqual([
      expect.objectContaining({ id: "p-2", text: "two", type: "message" }),
    ])
    expect(await voiceAudioCodesLink.drain(conversationId)).toEqual([])
  })

  test("a push after connect is delivered through the notify channel", async () => {
    const { conversationId, token } = await openConversation()
    const client = await track(connect(port, conversationId, token))
    await vi.waitFor(() => expect(client.messages).toHaveLength(1), IO_WAIT)

    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("p-3", "three"),
    ])

    await vi.waitFor(() => expect(client.messages).toHaveLength(2), IO_WAIT)
    expect(activitiesOf(client.messages[1])).toEqual([
      expect.objectContaining({ id: "p-3", text: "three" }),
    ])
  })

  test("reconnect re-sends config with the collect state and drains the outbox once", async () => {
    const { conversationId, token } = await openConversation()
    await voiceCallSessionStore.create({
      callId: conversationId,
      contactSourceId: `voice:${conversationId}`,
      inboxId: "1",
      provider: "audiocodes",
      workspaceId: "1",
    })
    const first = await track(connect(port, conversationId, token))
    await vi.waitFor(() => expect(first.messages).toHaveLength(1), IO_WAIT)
    expect(activitiesOf(first.messages[0])).toEqual(baseConfigActivities(false))

    await voiceCallSessionStore.setDtmfCollect(conversationId, true)
    // A frame whose notify never reached the old socket (lost mid-drop): it
    // waits in the outbox for the reconnect.
    await cache.rpush(
      `voice:ac:out:${conversationId}`,
      JSON.stringify({ activities: [{ id: "r-1", type: "message" }] }),
    )

    const second = await track(connect(port, conversationId, token))
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("r-2", "after reconnect"),
    ])

    // The old socket is dropped by the server.
    await first.closed
    await vi.waitFor(() => expect(second.messages).toHaveLength(3), IO_WAIT)
    // Let any duplicate delivery surface before asserting it did not happen.
    await delay(200)

    expect(first.messages).toHaveLength(1)
    expect(second.messages).toHaveLength(3)
    expect(activitiesOf(second.messages[0])).toEqual(baseConfigActivities(true))
    expect(
      second.messages
        .slice(1)
        .flatMap((frame) => activitiesOf(frame).map((activity) => activity.id)),
    ).toEqual(["r-1", "r-2"])
    expect(await voiceAudioCodesLink.drain(conversationId)).toEqual([])
  })
})

describeWithRedis("createRealtimeGateway serves the AudioCodes socket", () => {
  test("registers /voice/audiocodes/:conversationId with the notify subscriber", async () => {
    const gateway = createRealtimeGateway(
      testGatewayOptions({
        redis: createRedisConnection(
          process.env.REDIS_URL ?? "redis://localhost:6379",
        ),
      }),
    )
    try {
      const port = await gateway.listen("127.0.0.1", 0)
      const token = `cbx_voice_${crypto.randomUUID()}`
      const conversationId = crypto.randomUUID()
      await voiceAudioCodesLink.openConversation(conversationId, {
        tokenHash: await webCryptoSha256Hex(token),
        workspaceId: "1",
      })
      try {
        expect(
          await requestUpgrade(
            port,
            `/voice/audiocodes/${crypto.randomUUID()}`,
            `Bearer ${token}`,
          ),
        ).toBe(404)
        const client = await connect(port, conversationId, token)
        await vi.waitFor(() => expect(client.messages).toHaveLength(1), IO_WAIT)
        await voiceAudioCodesLink.push(conversationId, [
          audiocodesMessage("g-1", "through the gateway"),
        ])
        await vi.waitFor(() => expect(client.messages).toHaveLength(2), IO_WAIT)
        client.socket.close()
      } finally {
        await voiceAudioCodesLink.closeConversation(conversationId)
      }
    } finally {
      await gateway.close()
      await cacheConnections.destroy()
    }
  })
})

const listenApp = async (
  app: uWS.TemplatedApp,
): Promise<{ port: number; stop: () => void }> => {
  const { promise, resolve, reject } = Promise.withResolvers<{
    port: number
    stop: () => void
  }>()
  app.listen("127.0.0.1", 0, (socket) => {
    if (!socket) {
      reject(new Error("listen failed"))
      return
    }
    resolve({
      port: uWS.us_socket_local_port(socket),
      stop: () => {
        uWS.us_listen_socket_close(socket)
        app.close()
      },
    })
  })
  return await promise
}

describeWithRedis("AudioCodes socket delivery failures", () => {
  afterAll(async () => {
    await cacheConnections.destroy()
  })

  test("a Redis error in the open task closes the socket so LiveHub reconnects", async () => {
    const token = `cbx_voice_${crypto.randomUUID()}`
    const conversationId = crypto.randomUUID()
    await voiceAudioCodesLink.openConversation(conversationId, {
      tokenHash: await webCryptoSha256Hex(token),
      workspaceId: "1",
    })
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("f-1", "kept for the reconnect"),
    ])
    const drain = vi
      .fn(voiceAudioCodesLink.drain)
      .mockRejectedValueOnce(new Error("redis blip"))
    const subscriber = (await cacheConnections.useExisting()).duplicate()
    const app = uWS.App()
    const voiceSocket = createVoiceAudioCodesSocket({
      app,
      link: {
        drain,
        getConversation: voiceAudioCodesLink.getConversation,
        requeueFront: voiceAudioCodesLink.requeueFront,
      },
      subscriber,
    })
    const { port, stop } = await listenApp(app)
    try {
      const first = await connect(port, conversationId, token)
      expect((await first.closed).code).toBe(1011)

      const second = await connect(port, conversationId, token)
      await vi.waitFor(() => expect(second.messages).toHaveLength(2), IO_WAIT)
      expect(activitiesOf(second.messages[0])).toEqual(
        baseConfigActivities(false),
      )
      expect(activitiesOf(second.messages[1])).toEqual([
        expect.objectContaining({ id: "f-1" }),
      ])
      second.socket.close()
    } finally {
      stop()
      await voiceSocket.close()
      subscriber.disconnect()
      await voiceAudioCodesLink.closeConversation(conversationId)
    }
  })

  test.each([
    { description: "send throws", failure: "throw" as const },
    { description: "send drops the frame", failure: "drop" as const },
  ])("requeues unsent frames in order and ends the socket when $description", async ({
    failure,
  }) => {
    const conversationId = crypto.randomUUID()
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("s-1", "sent"),
    ])
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("s-2", "fails"),
    ])
    await voiceAudioCodesLink.push(conversationId, [
      audiocodesMessage("s-3", "after the failure"),
    ])
    let behavior: uWS.WebSocketBehavior<{ conversationId: string }> | undefined
    const app = {
      ws: (_path: string, value: typeof behavior) => {
        behavior = value
      },
    }
    const subscriber = (await cacheConnections.useExisting()).duplicate()
    const voiceSocket = createVoiceAudioCodesSocket({
      app: app as never,
      subscriber,
    })
    const sent: string[] = []
    const end = vi.fn()
    const data = { closed: false, conversationId, ready: false }
    const socket = {
      end,
      getUserData: () => data,
      send: (frame: string) => {
        if (sent.length === 2) {
          if (failure === "throw") {
            throw new Error("Invalid access of closed uWS.WebSocket")
          }
          return 2
        }
        sent.push(frame)
        return 1
      },
    }
    try {
      behavior?.open?.(socket as never)
      await vi.waitFor(() => expect(end).toHaveBeenCalled(), IO_WAIT)
      expect(end).toHaveBeenCalledWith(1011, expect.any(String))
      await voiceSocket.close()
      expect(sent).toHaveLength(2)
      expect(activitiesOf(sent[1])).toEqual([
        expect.objectContaining({ id: "s-1" }),
      ])
      expect(
        (await voiceAudioCodesLink.drain(conversationId)).flatMap((frame) =>
          activitiesOf(frame).map((activity) => activity.id),
        ),
      ).toEqual(["s-2", "s-3"])
    } finally {
      subscriber.disconnect()
      await voiceAudioCodesLink.closeConversation(conversationId)
    }
  })
})

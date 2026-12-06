import type Redis from "ioredis"
import { describe, expect, test, vi } from "vitest"
import { voiceCallSessionStoreFactory } from "../src/voice-call-session-store"

const base = {
  provider: "twilio" as const,
  callId: "CA1",
  workspaceId: "w1",
  inboxId: "in1",
  contactSourceId: "+15550001",
}

function setup(overrides: Record<string, unknown> = {}) {
  const defineCommand = vi.fn()
  const client = {
    defineCommand,
    voiceCallCreate: vi.fn(async () => 1),
    voiceCallDeliver: vi.fn(async () => ["play"]),
    voiceCallTakeNext: vi.fn(async () => [0, '{"kind":"hangup"}']),
    voiceCallEnd: vi.fn(async () => 1),
    voiceCallAttachConversation: vi.fn(async () => 1),
    get: vi.fn(async () => null),
    ...overrides,
  }
  const store = voiceCallSessionStoreFactory(
    async () => client as unknown as Redis,
  )
  return { client, store, defineCommand }
}

describe("voiceCallSessionStoreFactory", () => {
  test("defines each Lua command once per client", async () => {
    const { store, defineCommand } = setup()
    await store.create(base)
    await store.end("CA1")
    await store.create(base)
    expect(defineCommand).toHaveBeenCalledTimes(17)
  })

  test("create maps script result and passes keys + ttl", async () => {
    const { store, client } = setup()
    await expect(store.create(base)).resolves.toBe("created")
    const args = client.voiceCallCreate.mock.calls[0] as unknown as string[]
    expect(args[0]).toBe("voice:call:CA1")
    expect(args[1]).toBe("voice:active:in1:+15550001")
    expect(args[3]).toBe("3600")
    client.voiceCallCreate.mockResolvedValueOnce(0)
    await expect(store.create(base)).resolves.toBe("exists")
  })

  test("deliver passes empty string for null conversationId", async () => {
    const { store, client } = setup()
    await store.deliver("CA1", { kind: "hangup" }, null)
    const args = client.voiceCallDeliver.mock.calls[0] as unknown as string[]
    expect(args[2]).toBe("")
  })

  test("attachConversation passes the call key, conversation and ttl", async () => {
    const { store, client } = setup()
    await expect(store.attachConversation("CA1", "conv-1")).resolves.toBe(true)
    expect(client.voiceCallAttachConversation).toHaveBeenCalledWith(
      "voice:call:CA1",
      "conv-1",
      "3600",
    )
    client.voiceCallAttachConversation.mockResolvedValueOnce(0)
    await expect(store.attachConversation("CA1", "conv-1")).resolves.toBe(false)
  })

  test("takeNext parses items and maps missing to null", async () => {
    const { store, client } = setup()
    await expect(store.takeNext("CA1")).resolves.toEqual({
      items: [{ kind: "hangup" }],
      done: false,
      hangingUp: false,
    })
    client.voiceCallTakeNext.mockResolvedValueOnce([2, ""] as never)
    await expect(store.takeNext("CA1")).resolves.toEqual({
      items: [],
      done: false,
      hangingUp: true,
      transferTo: null,
    })
    client.voiceCallTakeNext.mockResolvedValueOnce([2, "+15550001111"] as never)
    await expect(store.takeNext("CA1")).resolves.toEqual({
      items: [],
      done: false,
      hangingUp: true,
      transferTo: "+15550001111",
    })
    client.voiceCallTakeNext.mockResolvedValueOnce(false as never)
    await expect(store.takeNext("CA1")).resolves.toBeNull()
  })

  test("get restores empty queue/digitMap shapes", async () => {
    const { store } = setup({
      get: vi.fn(async () =>
        JSON.stringify({ ...base, queue: {}, digitMap: {} }),
      ),
    })
    const s = await store.get("CA1")
    expect(s?.queue).toEqual([])
    expect(s?.digitMap).toEqual({})
    expect(s?.hangingUp).toBe(false)
    expect(s?.keyBuffer).toBe("")
    expect(s?.expectingAnswer).toBe(false)
    expect(s?.heldAnswer).toBeNull()
  })
})

// @vitest-environment node

import { randomUUID } from "node:crypto"
import Redis from "ioredis"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  AUDIOCODES_NOTIFY_CHANNEL,
  audiocodesHangup,
  audiocodesMessage,
  voiceAudioCodesLinkFactory,
} from "../../src/voice-audiocodes-link"
import { realRedisUrl } from "./redis-url"

const redisUrl = realRedisUrl()

describe.skipIf(!redisUrl)("audiocodes link against Redis", () => {
  let client: Redis
  let link: ReturnType<typeof voiceAudioCodesLinkFactory>
  const run = randomUUID()
  const ids: string[] = []
  const conv = () => {
    const id = `c-${run}-${ids.length}`
    ids.push(id)
    return id
  }
  const texts = (frames: string[]) =>
    frames.flatMap((f) =>
      (JSON.parse(f).activities as { text?: string }[]).map((a) => a.text),
    )

  beforeAll(() => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required for Redis integration tests")
    }
    client = new Redis(redisUrl)
    link = voiceAudioCodesLinkFactory(async () => client)
  })

  afterAll(async () => {
    for (const id of ids) {
      await link.closeConversation(id)
    }
    await client.quit()
  })

  test("push then drain returns frames in order and empties the outbox", async () => {
    const id = conv()
    await link.push(id, [audiocodesMessage("1", "one")])
    await link.push(id, [audiocodesMessage("2", "two"), audiocodesHangup()])
    expect(await client.ttl(`voice:ac:out:${id}`)).toBeGreaterThan(3500)
    const frames = await link.drain(id)
    expect(frames).toHaveLength(2)
    expect(texts(frames)).toEqual(["one", "two", undefined])
    expect(await link.drain(id)).toEqual([])
  })

  test("push publishes the conversationId on voice:ac:notify", async () => {
    const id = conv()
    const sub = client.duplicate()
    try {
      const got = new Promise<string>((resolve) => {
        sub.on("message", (channel, message) => {
          if (channel === AUDIOCODES_NOTIFY_CHANNEL && message === id) {
            resolve(message)
          }
        })
      })
      await sub.subscribe(AUDIOCODES_NOTIFY_CHANNEL)
      await link.push(id, [audiocodesMessage("1", "x")])
      expect(await got).toBe(id)
    } finally {
      sub.disconnect()
    }
  })

  test("requeueFront puts frames back before newer ones", async () => {
    const id = conv()
    await link.push(id, [audiocodesMessage("1", "a")])
    await link.push(id, [audiocodesMessage("2", "b")])
    const drained = await link.drain(id)
    await link.push(id, [audiocodesMessage("3", "c")])
    await link.requeueFront(id, drained)
    expect(texts(await link.drain(id))).toEqual(["a", "b", "c"])
  })

  test("requeueFront publishes the conversationId on voice:ac:notify", async () => {
    const id = conv()
    const sub = client.duplicate()
    try {
      const got = new Promise<string>((resolve) => {
        sub.on("message", (channel, message) => {
          if (channel === AUDIOCODES_NOTIFY_CHANNEL && message === id) {
            resolve(message)
          }
        })
      })
      await sub.subscribe(AUDIOCODES_NOTIFY_CHANNEL)
      await link.requeueFront(id, [JSON.stringify({ activities: [] })])
      expect(await got).toBe(id)
    } finally {
      sub.disconnect()
    }
  })

  test("openConversation/getConversation round-trip with TTL 3600", async () => {
    const id = conv()
    expect(await link.getConversation(id)).toBeNull()
    await link.openConversation(id, { workspaceId: "w1", tokenHash: "h1" })
    expect(await link.getConversation(id)).toEqual({
      workspaceId: "w1",
      tokenHash: "h1",
    })
    const ttl = await client.ttl(`voice:ac:conv:${id}`)
    expect(ttl).toBeGreaterThan(3500)
    expect(ttl).toBeLessThanOrEqual(3600)
  })

  test("closeConversation removes record and outbox", async () => {
    const id = conv()
    await link.openConversation(id, { workspaceId: "w1", tokenHash: "h1" })
    await link.push(id, [audiocodesMessage("1", "a")])
    await link.closeConversation(id)
    expect(await link.getConversation(id)).toBeNull()
    expect(await client.exists(`voice:ac:out:${id}`)).toBe(0)
  })

  test("push and requeueFront reject when the outbox command fails", async () => {
    const id = conv()
    await client.set(`voice:ac:out:${id}`, "not a list", "EX", 60)
    await expect(link.push(id, [audiocodesMessage("1", "a")])).rejects.toThrow()
    await expect(link.requeueFront(id, ["{}"])).rejects.toThrow()
  })
})

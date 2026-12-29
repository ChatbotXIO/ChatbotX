// @vitest-environment node

import { cacheConnections } from "@chatbotx.io/redis"
import { afterAll, afterEach, describe, expect, test } from "vitest"
import type { InboxSendSignal } from "../src/inbox-send-pacing/policy"
import { bookSends, recordFeedback } from "../src/inbox-send-pacing/service"

// Real Redis, REDIS_URL pointing at a scratch database (db 5). The preset's
// default URL is a sentinel on port 1: the suite skips itself there.
const redisUrl = process.env.REDIS_URL
const hasRedis = redisUrl !== undefined && new URL(redisUrl).port !== "1"

const MESSENGER_CAP = 40
const inboxIds = new Set<string>()

const newInboxId = (): string => {
  const inboxId = `test-${crypto.randomUUID()}`
  inboxIds.add(inboxId)
  return inboxId
}

const keysOf = (inboxId: string) => ({
  seconds: `inbox-send:{${inboxId}}:seconds`,
  demand: `inbox-send:{${inboxId}}:demand`,
  cap: `inbox-send:{${inboxId}}:cap`,
})

const weights = (count: number, weight = 1): number[] =>
  Array.from({ length: count }, () => weight)

const signal = (overrides: Partial<InboxSendSignal> = {}): InboxSendSignal => ({
  rateLimited: false,
  usagePercent: null,
  regainAfterMs: null,
  ...overrides,
})

const redisNowMs = async (): Promise<number> => {
  const client = await cacheConnections.useExisting()
  const [seconds, micros] = await client.time()
  return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000)
}

const readHash = async (key: string): Promise<Record<string, string>> =>
  (await cacheConnections.useExisting()).hgetall(key)

const bookedPerSecond = async (inboxId: string): Promise<number[]> =>
  Object.values(await readHash(keysOf(inboxId).seconds)).map(Number)

const writeCapState = async (
  inboxId: string,
  state: Record<string, number>,
): Promise<void> => {
  const client = await cacheConnections.useExisting()
  await client.hset(keysOf(inboxId).cap, state)
}

const book = (
  inboxId: string,
  sourceId: string,
  ratePerMinute: number,
  recipientWeights: readonly number[],
) =>
  bookSends({
    inboxId,
    channel: "messenger",
    sourceId,
    ratePerMinute,
    weights: recipientWeights,
  })

describe.skipIf(!hasRedis)("inbox send pacing against Redis", () => {
  afterEach(async () => {
    const client = await cacheConnections.useExisting()
    const keys = [...inboxIds].flatMap((inboxId) =>
      Object.values(keysOf(inboxId)),
    )
    if (keys.length > 0) {
      await client.del(...keys)
    }
    inboxIds.clear()
  })

  afterAll(async () => {
    await cacheConnections.destroy()
  })

  describe("bookSends", () => {
    test("spreads one broadcast evenly over the window", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "a", 600, weights(600))

      expect(result.paused).toBe(false)
      expect(result.delaysMs).toHaveLength(600)
      const lastDelay = result.delaysMs.at(-1) ?? 0
      expect(lastDelay).toBeGreaterThan(50_000)
      expect(lastDelay).toBeLessThan(57_000)
      expect(Math.max(...(await bookedPerSecond(inboxId)))).toBeLessThanOrEqual(
        MESSENGER_CAP,
      )
    })

    test("a tick booked in several calls keeps one continuous spacing", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "a", 1000, weights(1000))

      expect(result.delaysMs).toHaveLength(1000)
      // Chunks continue each other: no restart at the window start, no pile-up.
      for (let index = 1; index < result.delaysMs.length; index += 1) {
        expect(result.delaysMs[index]).toBeGreaterThanOrEqual(
          (result.delaysMs[index - 1] ?? 0) - 50,
        )
      }
      expect(result.delaysMs.at(-1) ?? 0).toBeGreaterThan(50_000)
      expect(Math.max(...(await bookedPerSecond(inboxId)))).toBeLessThanOrEqual(
        MESSENGER_CAP,
      )
    })

    test("never books more than the cap in a second when broadcasts start together", async () => {
      const inboxId = newInboxId()

      await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          book(inboxId, `source-${index}`, 1000, weights(1000)),
        ),
      )

      const perSecond = await bookedPerSecond(inboxId)
      expect(Math.max(...perSecond)).toBeLessThanOrEqual(MESSENGER_CAP)
      expect(perSecond.reduce((sum, used) => sum + used, 0)).toBeGreaterThan(0)
    })

    test("scales every source down by the same share when demand is over the cap", async () => {
      const inboxId = newInboxId()

      const first = await book(inboxId, "a", 1000, weights(1000))
      const second = await book(inboxId, "b", 2000, weights(1000))

      // 2400 msg/min cap: a alone fits, then 3000 msg/min of demand gives 0.8.
      expect(first.delaysMs).toHaveLength(1000)
      expect(second.delaysMs.length).toBeGreaterThanOrEqual(800)
      expect(second.delaysMs.length).toBeLessThan(1000)
    })

    test("a source re-booking replaces its demand instead of adding to it", async () => {
      const inboxId = newInboxId()

      await book(inboxId, "a", 1000, weights(1000))
      await book(inboxId, "a", 100, weights(100))
      const other = await book(inboxId, "b", 1000, weights(1000))

      // a now wants 100/min, so b (1000/min) fits whole under 2400.
      expect(other.delaysMs).toHaveLength(1000)
      const demand = await readHash(keysOf(inboxId).demand)
      expect(demand.a?.startsWith("100:")).toBe(true)
    })

    test("an empty booking removes the source's demand", async () => {
      const inboxId = newInboxId()
      await book(inboxId, "a", 1000, weights(10))

      const result = await book(inboxId, "a", 1000, [])

      expect(result).toEqual({ paused: false, delaysMs: [] })
      expect(await readHash(keysOf(inboxId).demand)).toEqual({})
    })

    test("a demand entry past its 150 s expiry stops counting", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      await client.hset(
        keysOf(inboxId).demand,
        "ghost",
        `9000:${Date.now() - 1000}`,
      )

      const result = await book(inboxId, "a", 1000, weights(1000))

      expect(result.delaysMs).toHaveLength(1000)
      expect((await readHash(keysOf(inboxId).demand)).ghost).toBeUndefined()
    })

    test("many low-rate broadcasts each still book at least one recipient", async () => {
      const inboxId = newInboxId()

      const results = await Promise.all(
        Array.from({ length: 100 }, (_, index) =>
          book(inboxId, `low-${index}`, 10, weights(10)),
        ),
      )

      expect(results.every((result) => result.delaysMs.length >= 1)).toBe(true)
      expect(Math.max(...(await bookedPerSecond(inboxId)))).toBeLessThanOrEqual(
        MESSENGER_CAP,
      )
    })

    test("books at least one recipient even when the share rounds to zero", async () => {
      const inboxId = newInboxId()
      await book(inboxId, "big", 1000, weights(1000))
      await book(inboxId, "big2", 1000, weights(1000))

      const result = await book(inboxId, "tiny", 1, weights(1))

      expect(result.delaysMs.length).toBe(1)
    })

    test("refuses a source beyond 500 active sources on an inbox", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const expiresAt = Date.now() + 100_000
      await client.hset(
        keysOf(inboxId).demand,
        ...Array.from({ length: 500 }, (_, index) => [
          `s${index}`,
          `1:${expiresAt}`,
        ]).flat(),
      )

      const refused = await book(inboxId, "one-too-many", 10, weights(10))
      const existing = await book(inboxId, "s7", 10, weights(10))

      expect(refused).toEqual({ paused: false, delaysMs: [] })
      expect(existing.delaysMs.length).toBeGreaterThan(0)
    })

    test("clamps a weight above the cap to the cap so it can still be sent", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "heavy", 1, [500])

      expect(result.delaysMs).toHaveLength(1)
      expect(await bookedPerSecond(inboxId)).toEqual([MESSENGER_CAP])
    })

    test("normalises fractional, non-finite and oversized weights to whole messages within the cap", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "a", 10, [1.5, Number.NaN, 500])

      expect(result.delaysMs).toHaveLength(3)
      expect(
        (await bookedPerSecond(inboxId)).reduce((sum, used) => sum + used, 0),
      ).toBe(2 + 1 + MESSENGER_CAP)
    })

    test("fills the next second exactly to the cap before moving on", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const nextSecond = Math.floor((await redisNowMs()) / 1000) + 1
      await client.hset(keysOf(inboxId).seconds, {
        [nextSecond - 1]: MESSENGER_CAP,
        [nextSecond]: MESSENGER_CAP - 1,
      })

      const result = await book(inboxId, "a", 600, weights(3))

      const booked = await readHash(keysOf(inboxId).seconds)
      expect(result.delaysMs.every((delayMs) => delayMs >= 0)).toBe(true)
      expect(Number(booked[nextSecond])).toBe(MESSENGER_CAP)
      expect(Number(booked[nextSecond + 1])).toBe(2)
    })

    test("never books a slot in the part of the current second that already passed", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "a", 2400, weights(100))

      // Spaced 23 ms apart, the first recipients would land in the elapsed
      // part of this second and all be sent at once (delay 0).
      expect(result.delaysMs).toHaveLength(100)
      expect(Math.min(...result.delaysMs)).toBeGreaterThan(0)
      expect(Math.max(...(await bookedPerSecond(inboxId)))).toBeLessThanOrEqual(
        MESSENGER_CAP,
      )
    })

    test("keeps a TTL on the cap state after a recovery write", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await writeCapState(inboxId, { cap: 20, lastBadAt: now - 180_000 })
      expect(await client.pttl(keysOf(inboxId).cap)).toBe(-1)

      await book(inboxId, "a", 10, weights(10))

      expect(await client.pttl(keysOf(inboxId).cap)).toBeGreaterThan(0)
    })

    test("stops at the 70 s horizon and leaves the rest pending", async () => {
      const inboxId = newInboxId()

      const result = await book(inboxId, "long", 60, weights(1000, 4))

      // 70 s x 40/s = 2800 msgs at weight 4 = ~700 recipients.
      expect(result.delaysMs.length).toBeGreaterThan(600)
      expect(result.delaysMs.length).toBeLessThan(1000)
      expect(Math.max(...result.delaysMs)).toBeLessThanOrEqual(71_000)
    })

    test("skips a second that is already full and takes the next one", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const currentSecond = Math.floor((await redisNowMs()) / 1000)
      await client.hset(
        keysOf(inboxId).seconds,
        Object.fromEntries(
          [0, 1, 2, 3].map((offset) => [currentSecond + offset, MESSENGER_CAP]),
        ),
      )

      const result = await book(inboxId, "a", 1, [1])

      expect(result.delaysMs[0]).toBeGreaterThanOrEqual(2000)
    })

    test("drops seconds that have passed", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const currentSecond = Math.floor((await redisNowMs()) / 1000)
      await client.hset(keysOf(inboxId).seconds, {
        [currentSecond - 5]: 7,
        [currentSecond - 1]: 7,
      })

      await book(inboxId, "a", 10, weights(10))

      const seconds = Object.keys(await readHash(keysOf(inboxId).seconds))
      expect(seconds.every((second) => Number(second) >= currentSecond)).toBe(
        true,
      )
    })

    test("gives every key a TTL", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      await book(inboxId, "a", 10, weights(10))

      const keys = keysOf(inboxId)
      expect(await client.pttl(keys.seconds)).toBeGreaterThan(0)
      expect(await client.pttl(keys.demand)).toBeGreaterThan(0)
    })

    test("a channel without a policy is spread evenly and never touches Redis", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      const result = await bookSends({
        inboxId,
        channel: "webchat",
        sourceId: "a",
        ratePerMinute: 600,
        weights: weights(600),
      })

      expect(result.paused).toBe(false)
      expect(result.delaysMs).toHaveLength(600)
      expect(result.delaysMs[1]).toBeGreaterThan(result.delaysMs[0] ?? 0)
      expect(await client.exists(...Object.values(keysOf(inboxId)))).toBe(0)
    })
  })

  describe("pause", () => {
    test("books nothing and registers no demand while paused", async () => {
      const inboxId = newInboxId()
      await writeCapState(inboxId, {
        pausedUntil: (await redisNowMs()) + 60_000,
      })

      const result = await book(inboxId, "a", 600, weights(600))

      expect(result).toEqual({ paused: true, delaysMs: [] })
      expect(await readHash(keysOf(inboxId).demand)).toEqual({})
    })

    test("a source that drains during a pause drops its demand", async () => {
      const inboxId = newInboxId()
      await book(inboxId, "a", 10, weights(10))
      await writeCapState(inboxId, {
        pausedUntil: (await redisNowMs()) + 60_000,
      })

      const result = await book(inboxId, "a", 10, [])

      expect(result).toEqual({ paused: true, delaysMs: [] })
      expect(await readHash(keysOf(inboxId).demand)).toEqual({})
    })

    test("books again once the pause has passed", async () => {
      const inboxId = newInboxId()
      await writeCapState(inboxId, { pausedUntil: (await redisNowMs()) - 1 })

      const result = await book(inboxId, "a", 10, weights(10))

      expect(result.paused).toBe(false)
      expect(result.delaysMs).toHaveLength(10)
    })

    test("a rate-limited error pauses the inbox for booking", async () => {
      const inboxId = newInboxId()

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })

      expect((await book(inboxId, "a", 10, weights(10))).paused).toBe(true)
    })
  })

  describe("recordFeedback", () => {
    test("a good signal at full cap writes no state", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 10 }),
      })

      expect(await client.exists(keysOf(inboxId).cap)).toBe(0)
    })

    test("a rate-limited error halves the cap, pauses 60 s and keeps state alive for the pause", async () => {
      const inboxId = newInboxId()
      const before = await redisNowMs()

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })

      const state = await readHash(keysOf(inboxId).cap)
      expect(Number(state.cap)).toBe(20)
      expect(Number(state.pausedUntil)).toBeGreaterThanOrEqual(before + 60_000)
      expect(Number(state.lastBadAt)).toBeGreaterThanOrEqual(before)
    })

    test("usage 80% cuts the cap to 80% without a pause", async () => {
      const inboxId = newInboxId()

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 80 }),
      })

      const state = await readHash(keysOf(inboxId).cap)
      expect(Number(state.cap)).toBe(32)
      expect(Number(state.pausedUntil ?? 0)).toBe(0)
      expect(state.lastHeaderAt).toBeDefined()
    })

    test("usage 95% halves the cap and pauses 30 s", async () => {
      const inboxId = newInboxId()
      const before = await redisNowMs()

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 95 }),
      })

      const state = await readHash(keysOf(inboxId).cap)
      expect(Number(state.cap)).toBe(20)
      expect(Number(state.pausedUntil)).toBeGreaterThanOrEqual(before + 30_000)
      expect(Number(state.pausedUntil)).toBeLessThan(before + 40_000)
    })

    test("cuts the cap once per 30 s and only lengthens the pause for overlapping signals", async () => {
      const inboxId = newInboxId()
      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 95 }),
      })
      const afterFirst = await readHash(keysOf(inboxId).cap)

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })
      const afterSecond = await readHash(keysOf(inboxId).cap)

      expect(Number(afterSecond.cap)).toBe(20)
      expect(Number(afterSecond.lastCutAt)).toBe(Number(afterFirst.lastCutAt))
      expect(Number(afterSecond.pausedUntil)).toBeGreaterThan(
        Number(afterFirst.pausedUntil),
      )
      expect(Number(afterSecond.lastBadAt)).toBeGreaterThanOrEqual(
        Number(afterFirst.lastBadAt),
      )
    })

    test("a later, shorter pause never shortens an earlier longer one", async () => {
      const inboxId = newInboxId()
      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ regainAfterMs: 10 * 60_000 }),
      })
      const longPause = Number(
        (await readHash(keysOf(inboxId).cap)).pausedUntil,
      )

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })

      expect(Number((await readHash(keysOf(inboxId).cap)).pausedUntil)).toBe(
        longPause,
      )
    })

    test("cuts again once the 30 s cooldown has passed", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 31_000,
        lastCutAt: now - 31_000,
      })

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })

      expect(Number((await readHash(keysOf(inboxId).cap)).cap)).toBe(10)
    })

    test("never cuts below 1 message per second", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 1,
        lastBadAt: now - 31_000,
        lastCutAt: now - 31_000,
      })

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ rateLimited: true }),
      })

      expect(Number((await readHash(keysOf(inboxId).cap)).cap)).toBe(1)
    })

    test("a regain estimate keeps the state alive at least until the pause ends", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const twoHoursMs = 2 * 60 * 60_000

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ regainAfterMs: twoHoursMs }),
      })

      expect(await client.pttl(keysOf(inboxId).cap)).toBeGreaterThanOrEqual(
        twoHoursMs,
      )
    })

    test("a good signal only records the header time: it never resets the last bad time or raises the cap", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 1000,
        lastCutAt: now - 1000,
      })

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 10 }),
      })

      const state = await readHash(keysOf(inboxId).cap)
      expect(Number(state.cap)).toBe(20)
      expect(Number(state.lastBadAt)).toBe(now - 1000)
      expect(Number(state.lastHeaderAt)).toBeGreaterThanOrEqual(now)
    })

    test("a success with no header writes nothing", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      await recordFeedback({ inboxId, channel: "messenger", signal: signal() })

      expect(await client.exists(keysOf(inboxId).cap)).toBe(0)
    })

    test("records a good signal at most once a minute per inbox, a bad one every time", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const good = {
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 10 }),
      } as const
      await recordFeedback(good)
      await client.hset(keysOf(inboxId).cap, "lastHeaderAt", 1)

      await recordFeedback(good)

      expect(Number((await readHash(keysOf(inboxId).cap)).lastHeaderAt)).toBe(1)
      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 95 }),
      })
      expect(
        Number((await readHash(keysOf(inboxId).cap)).lastBadAt),
      ).toBeGreaterThan(1)
    })

    test("a channel without a policy ignores every signal", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      await recordFeedback({
        inboxId,
        channel: "webchat",
        signal: signal({ rateLimited: true, usagePercent: 99 }),
      })

      expect(await client.exists(keysOf(inboxId).cap)).toBe(0)
    })

    test("uses the channel's own starting cap", async () => {
      const inboxId = newInboxId()

      await recordFeedback({
        inboxId,
        channel: "whatsapp",
        signal: signal({ rateLimited: true }),
      })

      expect(Number((await readHash(keysOf(inboxId).cap)).cap)).toBe(40)
    })
  })

  describe("recovery on read", () => {
    const capAfterBooking = async (inboxId: string): Promise<number> => {
      await book(inboxId, "reader", 10, weights(10))
      return Number((await readHash(keysOf(inboxId).cap)).cap)
    }

    test("does not raise before 2 minutes since the last bad signal", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 119_000,
        lastHeaderAt: now,
      })

      expect(await capAfterBooking(inboxId)).toBe(20)
    })

    test("raises +2 per minute from 2 minutes on when headers are fresh", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 180_000,
        lastHeaderAt: now - 5000,
      })

      // Steps at 2:00 and 3:00 after the last bad signal.
      expect(await capAfterBooking(inboxId)).toBe(24)
    })

    test("raises +1 per 5 minutes when no header arrived in the window", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, { cap: 20, lastBadAt: now - 180_000 })

      expect(await capAfterBooking(inboxId)).toBe(21)
    })

    test("counts a step only once however often it is read", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 130_000,
        lastHeaderAt: now,
      })

      await capAfterBooking(inboxId)

      expect(await capAfterBooking(inboxId)).toBe(22)
    })

    test("never rises above the starting cap", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 39,
        lastBadAt: now - 3_600_000,
        lastHeaderAt: now,
      })

      expect(await capAfterBooking(inboxId)).toBe(MESSENGER_CAP)
    })

    test("a bad signal after a raise starts the quiet time over", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 180_000,
        lastCutAt: now - 180_000,
        lastHeaderAt: now,
      })
      await capAfterBooking(inboxId)

      await recordFeedback({
        inboxId,
        channel: "messenger",
        signal: signal({ usagePercent: 80 }),
      })

      const state = await readHash(keysOf(inboxId).cap)
      expect(Number(state.cap)).toBe(19)
      expect(await capAfterBooking(inboxId)).toBe(19)
    })
  })
})

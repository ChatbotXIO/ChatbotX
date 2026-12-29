// @vitest-environment node

import {
  INBOX_SEND_ADMISSION_TTL_MS,
  INBOX_SEND_CLAIM_GRACE_MS,
  INBOX_SEND_HORIZON_MS,
  INBOX_SEND_LEDGER_IDLE_TTL_MS,
} from "@chatbotx.io/database/partials"
import { cacheConnections } from "@chatbotx.io/redis"
import { afterAll, afterEach, describe, expect, test } from "vitest"
import type {
  AdmitSendResult,
  DeferredSend,
} from "../src/inbox-send-pacing/policy"
import {
  admitSend,
  bookSends,
  claimInFlight,
  releaseInFlight,
  renewInFlight,
} from "../src/inbox-send-pacing/service"

// Real Redis, REDIS_URL pointing at a scratch database (db 5). The preset's
// default URL is a sentinel on port 1: the suite skips itself there.
const redisUrl = process.env.REDIS_URL
const hasRedis = redisUrl !== undefined && new URL(redisUrl).port !== "1"

// 40/s x 70 s / 1.5 messages per job.
const MESSENGER_WINDOW = 1866
const inboxIds = new Set<string>()

const newInboxId = (): string => {
  const inboxId = `test-${crypto.randomUUID()}`
  inboxIds.add(inboxId)
  return inboxId
}

const keysOf = (inboxId: string) => ({
  cap: `inbox-send:{${inboxId}}:cap`,
  reservations: `inbox-send:{${inboxId}}:reservations`,
  admission: `inbox-send:{${inboxId}}:admission`,
  inFlight: `inbox-send:{${inboxId}}:in-flight`,
  demand: `inbox-send:{${inboxId}}:demand`,
  seconds: `inbox-send:{${inboxId}}:seconds`,
})

const redisNowMs = async (): Promise<number> => {
  const client = await cacheConnections.useExisting()
  const [seconds, micros] = await client.time()
  return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000)
}

const writeCapState = async (
  inboxId: string,
  state: Record<string, number>,
): Promise<void> => {
  const client = await cacheConnections.useExisting()
  await client.hset(keysOf(inboxId).cap, state)
}

const setKey = async (key: string, value: number): Promise<void> => {
  const client = await cacheConnections.useExisting()
  await client.set(key, String(value), "PX", 60_000)
}

const admit = (
  inboxId: string,
  heldSlotAt: number | null = null,
  weight = 1,
): Promise<AdmitSendResult> =>
  admitSend({ inboxId, channel: "messenger", weight, heldSlotAt })

const admitInOrder = async (
  inboxId: string,
  count: number,
): Promise<AdmitSendResult[]> => {
  const results: AdmitSendResult[] = []
  for (let index = 0; index < count; index += 1) {
    results.push(await admit(inboxId))
  }
  return results
}

const deferred = (result: AdmitSendResult): DeferredSend => {
  if (result.outcome !== "deferred") {
    throw new Error("expected the job to be deferred")
  }
  return result
}

const claims = (count: number, prefix = "job", startsInMs = 0) =>
  Array.from({ length: count }, (_, index) => ({
    jobId: `${prefix}-${index}`,
    startsInMs,
  }))

const ASKING_SOURCE = "asking-broadcast"

const claim = (
  inboxId: string,
  requested: readonly { jobId: string; startsInMs: number }[],
) =>
  claimInFlight({
    inboxId,
    channel: "messenger",
    sourceId: ASKING_SOURCE,
    claims: requested,
  })

describe.skipIf(!hasRedis)("inbox send gate and ledger against Redis", () => {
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

  describe("admitSend", () => {
    test("admits the first jobs within the burst and defers the next with a reserved slot", async () => {
      const inboxId = newInboxId()

      const admitted = await admitInOrder(inboxId, 5)
      const results = await admitInOrder(inboxId, 8)

      expect(admitted.every((result) => result.outcome === "admitted")).toBe(
        true,
      )
      const first = deferred(
        results.find((result) => result.outcome === "deferred") as DeferredSend,
      )
      expect(first.reason).toBe("reserved")
      expect(first.heldSlotAt).not.toBeNull()
    })

    test("a denied job reserves its own slot, one after another, inside the horizon", async () => {
      const inboxId = newInboxId()
      const results = await Promise.all(
        Array.from({ length: 200 }, () => admit(inboxId)),
      )

      const slots = results
        .filter((result) => result.outcome === "deferred")
        .map((result) => deferred(result))
      expect(slots.length).toBeGreaterThan(150)
      expect(slots.every((slot) => slot.reason === "reserved")).toBe(true)
      const retries = slots.map((slot) => slot.retryInMs)
      expect([...retries].sort((left, right) => left - right)).toEqual(retries)
      expect(new Set(retries).size).toBeGreaterThan(100)
      expect(Math.max(...retries)).toBeLessThanOrEqual(INBOX_SEND_HORIZON_MS)
    })

    test("never admits more than the burst when many jobs start at once", async () => {
      const inboxId = newInboxId()

      const results = await Promise.all(
        Array.from({ length: 300 }, () => admit(inboxId)),
      )

      const admittedCount = results.filter(
        (result) => result.outcome === "admitted",
      ).length
      expect(admittedCount).toBeGreaterThanOrEqual(5)
      expect(admittedCount).toBeLessThanOrEqual(8)
    })

    test("a job that wakes early is told to wait for the same slot", async () => {
      const inboxId = newInboxId()
      const slot = (await redisNowMs()) + 5000

      const result = deferred(await admit(inboxId, slot))

      expect(result.reason).toBe("early")
      expect(result.heldSlotAt).toBe(slot)
      expect(result.retryInMs).toBeGreaterThan(4000)
      expect(result.retryInMs).toBeLessThanOrEqual(5000)
    })

    test("a job that wakes on its slot is admitted without taking a new reservation", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      const result = await admit(inboxId, await redisNowMs())

      expect(result).toEqual({ outcome: "admitted" })
      expect(await client.exists(keysOf(inboxId).reservations)).toBe(0)
      expect(await client.exists(keysOf(inboxId).admission)).toBe(1)
    })

    test("a job that wakes very late keeps its place: admitted, no new reservation", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      const result = await admit(inboxId, (await redisNowMs()) - 30_000)

      expect(result).toEqual({ outcome: "admitted" })
      expect(await client.exists(keysOf(inboxId).reservations)).toBe(0)
    })

    test("a held slot only schedules the wakeup: the wake is checked against the committed pace again", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await setKey(keysOf(inboxId).admission, now + 10_000)

      const result = deferred(await admit(inboxId, now))

      expect(result.reason).toBe("busy")
      expect(result.retryInMs).toBeGreaterThan(9000)
      expect(result.retryInMs).toBeLessThanOrEqual(10_000)
      expect(result.heldSlotAt).not.toBeNull()
    })

    test("many late wakes at once do not catch up: only a burst is admitted, the rest queue behind a slot", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()

      const results = await Promise.all(
        Array.from({ length: 300 }, (_, index) =>
          admit(inboxId, now - 12_000 + index * 25),
        ),
      )

      const admittedCount = results.filter(
        (result) => result.outcome === "admitted",
      ).length
      const deferredResults = results
        .filter((result) => result.outcome === "deferred")
        .map(deferred)
      expect(admittedCount).toBeLessThanOrEqual(8)
      expect(
        deferredResults.every(
          (result) => result.reason === "reserved" || result.reason === "busy",
        ),
      ).toBe(true)
      const retries = deferredResults.map((result) => result.retryInMs)
      expect(Math.max(...retries)).toBeGreaterThan(5000)
      expect(new Set(retries).size).toBeGreaterThan(200)
    })

    test("obeys a cap cut made after the slots were reserved, when the held jobs wake", async () => {
      const inboxId = newInboxId()
      await admitInOrder(inboxId, 5)
      const reserved = (await admitInOrder(inboxId, 20)).map(deferred)
      expect(reserved.every((result) => result.reason === "reserved")).toBe(
        true,
      )
      await writeCapState(inboxId, { cap: 2, lastBadAt: await redisNowMs() })

      const wakes: AdmitSendResult[] = []
      for (const _ of reserved) {
        wakes.push(await admit(inboxId, await redisNowMs()))
      }

      // At 2/s a burst is 2.5 s of sends: a handful is admitted, not 20.
      const admittedCount = wakes.filter(
        (result) => result.outcome === "admitted",
      ).length
      expect(admittedCount).toBeLessThanOrEqual(6)
      const requeued = wakes
        .filter((result) => result.outcome === "deferred")
        .map(deferred)
        .filter((result) => result.reason === "reserved")
      expect(requeued.length).toBeGreaterThanOrEqual(3)
      for (let index = 1; index < requeued.length; index += 1) {
        const step =
          (requeued[index]?.retryInMs ?? 0) -
          (requeued[index - 1]?.retryInMs ?? 0)
        expect(step).toBeGreaterThanOrEqual(400)
      }
    })

    test("a job heavier than the burst is admitted and holds the pace back for its own weight", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const before = await redisNowMs()

      const heavy = await admit(inboxId, null, 20)
      const after = await redisNowMs()
      const admissionTat = Number(await client.get(keysOf(inboxId).admission))
      const next = deferred(await admit(inboxId))
      const secondHeavy = await admit(inboxId, null, 20)

      expect(heavy).toEqual({ outcome: "admitted" })
      // 20 messages at 40/s = 500 ms ahead of now.
      expect(admissionTat).toBeGreaterThanOrEqual(before + 499)
      expect(admissionTat).toBeLessThanOrEqual(after + 501)
      expect(next.retryInMs).toBeGreaterThanOrEqual(375)
      expect(secondHeavy.outcome).toBe("deferred")
    })

    test("a held slot further ahead than any reservation can be is ignored", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      const result = await admit(inboxId, (await redisNowMs()) + 600_000)

      expect(result).toEqual({ outcome: "admitted" })
      expect(await client.exists(keysOf(inboxId).reservations)).toBe(1)
    })

    test("a pause defers to its end and drops the held slot", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, { pausedUntil: now + 30_000 })

      const result = deferred(await admit(inboxId, now + 1000))

      expect(result.reason).toBe("paused")
      expect(result.heldSlotAt).toBeNull()
      expect(result.retryInMs).toBeGreaterThan(29_000)
      expect(result.retryInMs).toBeLessThanOrEqual(30_000)
    })

    test("admits again once the pause has ended", async () => {
      const inboxId = newInboxId()
      await writeCapState(inboxId, { pausedUntil: (await redisNowMs()) - 1 })

      expect(await admit(inboxId)).toEqual({ outcome: "admitted" })
    })

    test("defers to the horizon end without a slot when the calendar is full", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await setKey(keysOf(inboxId).reservations, now + 200_000)

      const result = deferred(await admit(inboxId))

      expect(result.reason).toBe("horizonFull")
      expect(result.heldSlotAt).toBeNull()
      expect(result.retryInMs).toBe(INBOX_SEND_HORIZON_MS)
      expect(Number(await client.get(keysOf(inboxId).reservations))).toBe(
        now + 200_000,
      )
    })

    test("both calendars outlive the furthest reservation", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      await admitInOrder(inboxId, 8)

      for (const key of [
        keysOf(inboxId).reservations,
        keysOf(inboxId).admission,
      ]) {
        const ttl = await client.pttl(key)
        expect(ttl).toBeGreaterThan(INBOX_SEND_ADMISSION_TTL_MS - 1000)
        expect(ttl).toBeLessThanOrEqual(INBOX_SEND_ADMISSION_TTL_MS + 1000)
      }
    })

    test("applies the shared recovery to the cap it reads", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, {
        cap: 20,
        lastBadAt: now - 180_000,
        lastHeaderAt: now - 5000,
      })

      await admit(inboxId)

      const client = await cacheConnections.useExisting()
      expect(Number(await client.hget(keysOf(inboxId).cap, "cap"))).toBe(24)
    })
  })

  describe("claimInFlight", () => {
    test("grants up to the window and nothing more", async () => {
      const inboxId = newInboxId()

      const first = await claim(inboxId, claims(2000))
      const second = await claim(inboxId, claims(10, "other"))

      expect(first).toMatchObject({ granted: MESSENGER_WINDOW, room: 0 })
      expect(second).toMatchObject({ granted: 0, room: 0 })
    })

    test("grants a prefix of the claims, in order", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      await claim(inboxId, claims(MESSENGER_WINDOW - 2))

      const result = await claim(inboxId, claims(5, "tail"))

      expect(result).toMatchObject({ granted: 2, room: 0 })
      expect(await client.zscore(keysOf(inboxId).inFlight, "tail-1")).not.toBe(
        null,
      )
      expect(await client.zscore(keysOf(inboxId).inFlight, "tail-2")).toBe(null)
    })

    test("grants a prefix that ends inside a later chunk of a large claim", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      await claim(inboxId, claims(MESSENGER_WINDOW - 250))

      const result = await claim(inboxId, claims(450, "big"))

      expect(result).toMatchObject({ granted: 250, room: 0 })
      expect(await client.zscore(keysOf(inboxId).inFlight, "big-249")).not.toBe(
        null,
      )
      expect(await client.zscore(keysOf(inboxId).inFlight, "big-250")).toBe(
        null,
      )
    })

    test("claiming the same large batch again takes no further room", async () => {
      const inboxId = newInboxId()
      await claim(inboxId, claims(450))

      const again = await claim(inboxId, claims(450))

      expect(again).toMatchObject({
        granted: 450,
        room: MESSENGER_WINDOW - 450,
      })
    })

    test("reads the room without claiming", async () => {
      const inboxId = newInboxId()
      await claim(inboxId, claims(100))

      const result = await claim(inboxId, [])

      expect(result).toMatchObject({
        granted: 0,
        room: MESSENGER_WINDOW - 100,
      })
    })

    test("a claim's deadline is its start plus the grace", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const before = await redisNowMs()

      await claim(inboxId, [{ jobId: "only", startsInMs: 20_000 }])

      const deadline = Number(
        await client.zscore(keysOf(inboxId).inFlight, "only"),
      )
      expect(deadline).toBeGreaterThanOrEqual(
        before + 20_000 + INBOX_SEND_CLAIM_GRACE_MS,
      )
      expect(deadline).toBeLessThan(before + 25_000 + INBOX_SEND_CLAIM_GRACE_MS)
      expect(await client.pttl(keysOf(inboxId).inFlight)).toBeGreaterThan(
        INBOX_SEND_CLAIM_GRACE_MS,
      )
    })

    test("the ledger outlives a day without activity after its furthest deadline, on claim, renew and release alike", async () => {
      const client = await cacheConnections.useExisting()
      const ledgerTtl = (inboxId: string) =>
        client.pttl(keysOf(inboxId).inFlight)
      const claimed = newInboxId()
      await claim(claimed, claims(2))
      expect(await ledgerTtl(claimed)).toBeGreaterThan(
        INBOX_SEND_LEDGER_IDLE_TTL_MS,
      )

      const renewed = newInboxId()
      const now = await redisNowMs()
      await client.zadd(keysOf(renewed).inFlight, now - 1000, "queued")
      await client.pexpire(keysOf(renewed).inFlight, 5000)
      await renewInFlight({
        inboxId: renewed,
        channel: "messenger",
        jobIds: ["queued"],
      })
      expect(await ledgerTtl(renewed)).toBeGreaterThan(
        INBOX_SEND_LEDGER_IDLE_TTL_MS,
      )

      const released = newInboxId()
      await client.zadd(
        keysOf(released).inFlight,
        now - 1000,
        "gone",
        now - 500,
        "still-queued",
      )
      await client.pexpire(keysOf(released).inFlight, 5000)
      await releaseInFlight({
        inboxId: released,
        channel: "messenger",
        jobIds: ["gone"],
      })
      expect(await ledgerTtl(released)).toBeGreaterThan(
        INBOX_SEND_LEDGER_IDLE_TTL_MS - 5000,
      )
      expect(
        await client.zscore(keysOf(released).inFlight, "still-queued"),
      ).not.toBe(null)
    })

    test("past-due members are still there long after their deadline plus a minute", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await client.zadd(keysOf(inboxId).inFlight, now - 3_600_000, "queued")
      await client.pexpire(keysOf(inboxId).inFlight, 5000)

      const room = await claimInFlight({
        inboxId,
        channel: "messenger",
        sourceId: ASKING_SOURCE,
        claims: [],
        expiredLimit: 10,
      })

      expect(room.expiredJobIds).toEqual(["queued"])
      expect(await client.pttl(keysOf(inboxId).inFlight)).toBeGreaterThan(
        INBOX_SEND_LEDGER_IDLE_TTL_MS - 5000,
      )
    })

    test("a claim past its deadline keeps counting until it is renewed or released", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await client.zadd(
        keysOf(inboxId).inFlight,
        ...Array.from({ length: MESSENGER_WINDOW }, (_, index) => [
          now - 1000,
          `old-${index}`,
        ]).flat(),
      )

      const full = await claim(inboxId, claims(10))
      expect(full).toMatchObject({ granted: 0, room: 0 })

      await releaseInFlight({
        inboxId,
        channel: "messenger",
        jobIds: ["old-0", "old-1"],
      })
      const freed = await claim(inboxId, claims(10))
      expect(freed).toMatchObject({ granted: 2, room: 0 })
    })

    test("lists past-due claims, oldest first, up to the limit", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await client.zadd(
        keysOf(inboxId).inFlight,
        now - 3000,
        "oldest",
        now - 2000,
        "older",
        now - 1000,
        "old",
        now + 600_000,
        "live",
      )

      const limited = await claimInFlight({
        inboxId,
        channel: "messenger",
        sourceId: ASKING_SOURCE,
        claims: [],
        expiredLimit: 2,
      })
      const none = await claim(inboxId, [])

      expect(limited.expiredJobIds).toEqual(["oldest", "older"])
      expect(none.expiredJobIds).toEqual([])
    })

    test("renewing moves a deadline to now plus the grace, keeps the ledger alive and never brings back a released id", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()
      const now = await redisNowMs()
      await client.zadd(keysOf(inboxId).inFlight, now - 1000, "queued")
      await client.pexpire(keysOf(inboxId).inFlight, 5000)

      await renewInFlight({
        inboxId,
        channel: "messenger",
        jobIds: ["queued", "released"],
      })

      const deadline = Number(
        await client.zscore(keysOf(inboxId).inFlight, "queued"),
      )
      expect(deadline).toBeGreaterThanOrEqual(
        now + INBOX_SEND_CLAIM_GRACE_MS - 1000,
      )
      expect(deadline).toBeLessThan(now + INBOX_SEND_CLAIM_GRACE_MS + 5000)
      expect(await client.pttl(keysOf(inboxId).inFlight)).toBeGreaterThan(
        INBOX_SEND_CLAIM_GRACE_MS - 5000,
      )
      expect(await client.zscore(keysOf(inboxId).inFlight, "released")).toBe(
        null,
      )
      const after = await claimInFlight({
        inboxId,
        channel: "messenger",
        sourceId: ASKING_SOURCE,
        claims: [],
        expiredLimit: 10,
      })
      expect(after.expiredJobIds).toEqual([])
    })

    test("concurrent claims never exceed the window", async () => {
      const inboxId = newInboxId()
      const client = await cacheConnections.useExisting()

      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          claim(inboxId, claims(300, `planner-${index}`)),
        ),
      )

      const granted = results.reduce((sum, result) => sum + result.granted, 0)
      expect(granted).toBe(MESSENGER_WINDOW)
      expect(await client.zcard(keysOf(inboxId).inFlight)).toBe(
        MESSENGER_WINDOW,
      )
    })

    test("the window follows the current cap", async () => {
      const inboxId = newInboxId()
      await writeCapState(inboxId, { cap: 10, lastBadAt: await redisNowMs() })

      const result = await claim(inboxId, claims(5000))

      expect(result.granted).toBe(466)
    })

    test("counts the asking sender among the active ones, registered or not", async () => {
      const inboxId = newInboxId()
      expect((await claim(inboxId, [])).activeSources).toBe(1)

      for (const sourceId of ["broadcast-a", "broadcast-b"]) {
        await bookSends({
          inboxId,
          channel: "messenger",
          sourceId,
          ratePerMinute: 60,
          weights: [1],
        })
      }
      const unregistered = await claim(inboxId, [])
      const registered = await claimInFlight({
        inboxId,
        channel: "messenger",
        sourceId: "broadcast-a",
        claims: [],
      })

      expect(unregistered.activeSources).toBe(3)
      expect(registered.activeSources).toBe(2)
    })

    test("reports a paused inbox, and not once the pause is over", async () => {
      const inboxId = newInboxId()
      const now = await redisNowMs()
      await writeCapState(inboxId, { cap: 40, pausedUntil: now + 60_000 })
      expect((await claim(inboxId, [])).paused).toBe(true)

      await writeCapState(inboxId, { cap: 40, pausedUntil: now - 1000 })

      expect((await claim(inboxId, [])).paused).toBe(false)
    })
  })

  describe("releaseInFlight", () => {
    test("gives the places back, and releasing again changes nothing", async () => {
      const inboxId = newInboxId()
      await claim(inboxId, claims(5))
      await claim(inboxId, claims(3, "keep"))

      await releaseInFlight({
        inboxId,
        channel: "messenger",
        jobIds: claims(5).map((entry) => entry.jobId),
      })
      await releaseInFlight({
        inboxId,
        channel: "messenger",
        jobIds: ["job-0", "never-claimed"],
      })

      expect(await claim(inboxId, [])).toMatchObject({
        granted: 0,
        room: MESSENGER_WINDOW - 3,
      })
    })

    test("an empty list is a no-op", async () => {
      const inboxId = newInboxId()
      await claim(inboxId, claims(2))

      await releaseInFlight({ inboxId, channel: "messenger", jobIds: [] })

      expect(await claim(inboxId, [])).toMatchObject({
        granted: 0,
        room: MESSENGER_WINDOW - 2,
      })
    })
  })

  test.each([
    [
      "admitSend",
      (inboxId: string) =>
        admitSend({ inboxId, channel: "webchat", weight: 3, heldSlotAt: null }),
    ],
    [
      "claimInFlight",
      (inboxId: string) =>
        claimInFlight({
          inboxId,
          channel: "webchat",
          sourceId: ASKING_SOURCE,
          claims: claims(5),
        }),
    ],
    [
      "renewInFlight",
      (inboxId: string) =>
        renewInFlight({ inboxId, channel: "webchat", jobIds: ["job-0"] }),
    ],
    [
      "releaseInFlight",
      (inboxId: string) =>
        releaseInFlight({ inboxId, channel: "webchat", jobIds: ["job-0"] }),
    ],
  ])("%s on a channel without a policy never touches Redis", async (_name, call) => {
    const inboxId = newInboxId()
    const client = await cacheConnections.useExisting()

    await call(inboxId)

    expect(await client.exists(...Object.values(keysOf(inboxId)))).toBe(0)
  })
})

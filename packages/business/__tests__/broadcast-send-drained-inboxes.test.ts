// @vitest-environment node

import { cacheConnections } from "@chatbotx.io/redis"
import { afterAll, afterEach, describe, expect, test } from "vitest"
import {
  BROADCAST_DRAINED_INBOXES_TTL_SECONDS,
  listDrainedInboxIds,
  markInboxesDrained,
} from "../src/broadcast/send-drained-inboxes"

// Real Redis, REDIS_URL pointing at a scratch database (db 5); skipped on the preset's sentinel URL.
const redisUrl = process.env.REDIS_URL
const hasRedis = redisUrl !== undefined && new URL(redisUrl).port !== "1"

const broadcastIds = new Set<string>()

const newRun = (resumeCount = 0) => {
  const broadcastId = `test-${crypto.randomUUID()}`
  broadcastIds.add(broadcastId)
  return { broadcastId, resumeCount }
}

const keyOf = (run: { broadcastId: string; resumeCount: number }) =>
  `broadcast-send:${run.broadcastId}:${run.resumeCount}:drained`

describe.skipIf(!hasRedis)("broadcast drained inboxes against Redis", () => {
  afterEach(async () => {
    const client = await cacheConnections.useExisting()
    for (const broadcastId of broadcastIds) {
      for (const resumeCount of [0, 1]) {
        await client.del(keyOf({ broadcastId, resumeCount }))
      }
    }
    broadcastIds.clear()
  })

  afterAll(async () => {
    await cacheConnections.destroy()
  })

  test("a run with nothing marked has no drained inbox", async () => {
    expect(await listDrainedInboxIds(newRun())).toEqual([])
  })

  test("remembers marked inboxes across calls, without duplicates", async () => {
    const run = newRun()

    await markInboxesDrained(run, ["a", "b"])
    await markInboxesDrained(run, ["b", "c"])

    expect((await listDrainedInboxIds(run)).sort()).toEqual(["a", "b", "c"])
  })

  test("a new epoch starts with an empty set", async () => {
    const run = newRun(0)
    await markInboxesDrained(run, ["a"])

    expect(await listDrainedInboxIds({ ...run, resumeCount: 1 })).toEqual([])
  })

  test("sets a TTL on write and refreshes it", async () => {
    const run = newRun()
    const client = await cacheConnections.useExisting()

    await markInboxesDrained(run, ["a"])
    const ttl = await client.ttl(keyOf(run))
    expect(ttl).toBeGreaterThan(BROADCAST_DRAINED_INBOXES_TTL_SECONDS - 10)
    expect(ttl).toBeLessThanOrEqual(BROADCAST_DRAINED_INBOXES_TTL_SECONDS)

    await client.expire(keyOf(run), 30)
    await markInboxesDrained(run, ["b"])
    expect(await client.ttl(keyOf(run))).toBeGreaterThan(
      BROADCAST_DRAINED_INBOXES_TTL_SECONDS - 10,
    )
  })

  test("reading refreshes the TTL, so the set lives as long as the run is read", async () => {
    const run = newRun()
    const client = await cacheConnections.useExisting()
    await markInboxesDrained(run, ["a"])
    await client.expire(keyOf(run), 30)

    expect(await listDrainedInboxIds(run)).toEqual(["a"])

    expect(await client.ttl(keyOf(run))).toBeGreaterThan(
      BROADCAST_DRAINED_INBOXES_TTL_SECONDS - 10,
    )
  })

  test("reading a run with no set creates no key", async () => {
    const run = newRun()
    const client = await cacheConnections.useExisting()

    await listDrainedInboxIds(run)

    expect(await client.exists(keyOf(run))).toBe(0)
  })

  test("marking nothing writes no key", async () => {
    const run = newRun()

    await markInboxesDrained(run, [])

    const client = await cacheConnections.useExisting()
    expect(await client.exists(keyOf(run))).toBe(0)
  })
})

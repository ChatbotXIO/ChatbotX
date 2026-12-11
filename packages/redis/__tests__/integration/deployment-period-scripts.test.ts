// @vitest-environment node

import { randomUUID as createId } from "node:crypto"
import {
  DEPLOYMENT_QUOTA_PERIOD_FIELD,
  LIVE_COUNTER_APPLY_CODES,
  LIVE_COUNTER_APPLY_LUA,
  LIVE_COUNTER_OPS,
  type LiveCounterOp,
  RAISE_LIVE_COUNTER_LUA,
  ROLL_DEPLOYMENT_PERIOD_LUA,
} from "@chatbotx.io/utils/cache-keys"
import Redis from "ioredis"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { realRedisUrl } from "./redis-url"

const redisUrl = realRedisUrl()

const NOVEMBER = "2026-11-01T00:00:00.000Z"
const DECEMBER = "2026-12-01T00:00:00.000Z"

/** The deployment Lua scripts, run as written against a real Redis. */
describe.skipIf(!redisUrl)("deployment period scripts against Redis", () => {
  let client: Redis
  const keys = new Set<string>()

  beforeAll(() => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required for Redis integration tests")
    }
    client = new Redis(redisUrl)
  })

  afterEach(async () => {
    if (keys.size > 0) {
      await client.del(...keys)
      keys.clear()
    }
  })

  afterAll(async () => {
    await client.quit()
  })

  const uniqueKey = (): string => {
    const key = `test:deployment-quota-live:${createId()}`
    keys.add(key)
    return key
  }

  const roll = (key: string, periodIso: string) =>
    client.eval(ROLL_DEPLOYMENT_PERIOD_LUA, 1, key, periodIso)

  const apply = (
    key: string,
    periodIso: string,
    field: string,
    op: LiveCounterOp,
    amount: number,
  ) =>
    client.eval(
      LIVE_COUNTER_APPLY_LUA,
      1,
      key,
      periodIso,
      field,
      op,
      String(amount),
    ) as Promise<[number, number]>

  const raise = (
    key: string,
    field: string,
    value: number,
    period?: { field: string; iso: string },
  ) =>
    client.eval(
      RAISE_LIVE_COUNTER_LUA,
      1,
      key,
      period?.field ?? "",
      period?.iso ?? "",
      field,
      String(value),
    )

  test("roll resets both period counters and moves a stale marker", async () => {
    const key = uniqueKey()
    await client.hset(key, {
      mac: "40",
      monthlyBotMessages: "7",
      workspaces: "3",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: NOVEMBER,
    })

    await expect(roll(key, DECEMBER)).resolves.toBe(1)
    await expect(client.hgetall(key)).resolves.toEqual({
      mac: "0",
      monthlyBotMessages: "0",
      workspaces: "3",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: DECEMBER,
    })
    // Already on the month: a second roll is a no-op.
    await expect(roll(key, DECEMBER)).resolves.toBe(0)
  })

  test("roll leaves a hash with no marker alone", async () => {
    const key = uniqueKey()
    await client.hset(key, { mac: "40" })

    await expect(roll(key, DECEMBER)).resolves.toBe(0)
    await expect(client.hgetall(key)).resolves.toEqual({ mac: "40" })
  })

  test("an increment on a missing field is refused unwritten", async () => {
    const key = uniqueKey()

    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.increment, 2),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.missing, 0])
    await expect(client.exists(key)).resolves.toBe(0)
  })

  test("roll-then-increment lands on this month's counter", async () => {
    const key = uniqueKey()
    await client.hset(key, {
      mac: "40",
      monthlyBotMessages: "7",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: NOVEMBER,
    })

    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.increment, 2),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.applied, 2])
    await expect(
      client.hmget(key, "mac", "monthlyBotMessages", "periodStart"),
    ).resolves.toEqual(["2", "0", DECEMBER])
  })

  test("a resource counter (no period) is never rolled", async () => {
    const key = uniqueKey()
    await client.hset(key, {
      workspaces: "3",
      mac: "40",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: NOVEMBER,
    })

    await expect(
      apply(key, "", "workspaces", LIVE_COUNTER_OPS.increment, 1),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.applied, 4])
    await expect(client.hget(key, "mac")).resolves.toBe("40")
  })

  test("admit stops at the limit; decrement floors at 0", async () => {
    const key = uniqueKey()
    await client.hset(key, {
      mac: "1",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: DECEMBER,
    })

    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.admit, 2),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.applied, 2])
    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.admit, 2),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.refused, 2])
    // A negative limit is unlimited.
    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.admit, -1),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.applied, 3])
    await expect(
      apply(key, DECEMBER, "mac", LIVE_COUNTER_OPS.decrement, 10),
    ).resolves.toEqual([LIVE_COUNTER_APPLY_CODES.applied, 0])
  })

  test("a raise for another period leaves the counter alone", async () => {
    const key = uniqueKey()
    await client.hset(key, {
      mac: "5",
      [DEPLOYMENT_QUOTA_PERIOD_FIELD]: DECEMBER,
    })
    const period = (iso: string) => ({
      field: DEPLOYMENT_QUOTA_PERIOD_FIELD,
      iso,
    })

    await expect(raise(key, "mac", 50, period(NOVEMBER))).resolves.toBe(0)
    await expect(client.hget(key, "mac")).resolves.toBe("5")
    await expect(raise(key, "mac", 50, period(DECEMBER))).resolves.toBe(1)
    await expect(raise(key, "mac", 10, period(DECEMBER))).resolves.toBe(0)
    await expect(client.hget(key, "mac")).resolves.toBe("50")
  })
})

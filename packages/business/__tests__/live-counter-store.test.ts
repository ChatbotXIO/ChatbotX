import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// LiveCounterStore.getLiveCounts — the batched, near-real-time read that backs
// the usage display. Exercised through userQuotaService.getLiveUsage (which
// delegates to the real store with the per-user config). Verifies: one HMGET
// for all metrics, single-fetch cold-seeding of missing fields, fail-closed
// handling of corrupt fields, and a full DB fallback on any Redis error.
// ---------------------------------------------------------------------------

const findFirstQuota = vi.fn(async () => null as unknown)
vi.mock("@chatbotx.io/database/client", () => ({
  db: { query: { userQuotaModel: { findFirst: findFirstQuota } } },
  eq: vi.fn(),
  sql: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({ userQuotaModel: {} }))

// Metric → live-hash field order, as the store derives it from `usedColumns`.
const METRIC_ORDER = [
  "workspaces",
  "channels",
  "teamMembers",
  "subAccounts",
  "contacts",
  "mac",
  "botMessages",
  "monthlyBotMessages",
] as const

const redisClient = {
  hmget: vi.fn(async (..._args: unknown[]) => [] as (string | null)[]),
  hsetnx: vi.fn(async () => 1),
  hget: vi.fn(async () => null),
  hincrby: vi.fn(async () => 1),
  del: vi.fn(async () => 1),
}
const cacheConnections = {
  useExisting: vi.fn(async () => redisClient),
}
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    get: vi.fn(async () => null),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  },
  cacheConnections,
  invalidateCacheByTags: vi.fn(async () => undefined),
}))

const { userQuotaService } = await import("../src/user-quota/service")

const { distributedStore } = (await import(
  "@chatbotx.io/redis"
)) as unknown as {
  distributedStore: { delete: ReturnType<typeof vi.fn> }
}

const USER = "user-1"

/** A full UserQuota row so the store's `getUsed` can read every used column. */
const dbRow = {
  workspacesUsed: 10,
  channelsUsed: 20,
  teamMembersUsed: 30,
  subAccountsUsed: 35,
  contactsUsed: 40,
  macUsed: 50,
  botMessagesUsed: 60,
  monthlyBotMessagesUsed: 70,
}

beforeEach(() => {
  vi.clearAllMocks()
  cacheConnections.useExisting.mockResolvedValue(redisClient)
  findFirstQuota.mockResolvedValue(dbRow)
})

describe("LiveCounterStore.getLiveCounts (via getLiveUsage)", () => {
  test("returns parsed live values in one HMGET without touching the DB", async () => {
    redisClient.hmget.mockResolvedValue([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
    ])

    const usage = await userQuotaService.getLiveUsage(USER)

    expect(usage).toEqual({
      workspaces: 1,
      channels: 2,
      teamMembers: 3,
      subAccounts: 4,
      contacts: 5,
      mac: 6,
      botMessages: 7,
      monthlyBotMessages: 8,
    })
    expect(redisClient.hmget).toHaveBeenCalledTimes(1)
    expect(redisClient.hmget).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      ...METRIC_ORDER,
    )
    // Every field present → no cold-start seed, no DB read.
    expect(findFirstQuota).not.toHaveBeenCalled()
    expect(redisClient.hsetnx).not.toHaveBeenCalled()
  })

  test("cold-seeds a missing field from a single DB fetch", async () => {
    // mac field absent (cold start); the rest are live.
    redisClient.hmget.mockResolvedValue([
      "1",
      "2",
      "3",
      "4",
      "5",
      null,
      "7",
      "8",
    ])

    const usage = await userQuotaService.getLiveUsage(USER)

    // Missing mac resolves to the DB value (50); live fields keep their values.
    expect(usage).toEqual({
      workspaces: 1,
      channels: 2,
      teamMembers: 3,
      subAccounts: 4,
      contacts: 5,
      mac: 50,
      botMessages: 7,
      monthlyBotMessages: 8,
    })
    // One row fetch shared across all missing fields, and the field is seeded.
    expect(findFirstQuota).toHaveBeenCalledTimes(1)
    expect(redisClient.hsetnx).toHaveBeenCalledWith(
      `user-quota-live:${USER}`,
      "mac",
      "50",
    )
  })

  test("fails closed on a corrupt field by using the DB value", async () => {
    // contacts is non-numeric → must not coerce to NaN.
    redisClient.hmget.mockResolvedValue([
      "1",
      "2",
      "3",
      "4",
      "not-a-number",
      "6",
      "7",
      "8",
    ])

    const usage = await userQuotaService.getLiveUsage(USER)

    expect(usage.contacts).toBe(40)
    expect(usage.workspaces).toBe(1)
    expect(usage.mac).toBe(6)
  })

  test("falls back to the DB for every metric on a Redis error", async () => {
    cacheConnections.useExisting.mockRejectedValueOnce(new Error("redis down"))

    const usage = await userQuotaService.getLiveUsage(USER)

    expect(usage).toEqual({
      workspaces: 10,
      channels: 20,
      teamMembers: 30,
      subAccounts: 35,
      contacts: 40,
      mac: 50,
      botMessages: 60,
      monthlyBotMessages: 70,
    })
    expect(findFirstQuota).toHaveBeenCalledTimes(1)
  })
})

describe("LiveCounterStore.clearLive (via clearLiveCounters)", () => {
  test("deletes the live-counter hash and invalidates the cached row", async () => {
    await userQuotaService.clearLiveCounters(USER)

    expect(redisClient.del).toHaveBeenCalledWith(`user-quota-live:${USER}`)
    expect(distributedStore.delete).toHaveBeenCalledTimes(1)
  })

  test("still invalidates the cache and never throws when the Redis delete fails", async () => {
    redisClient.del.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      userQuotaService.clearLiveCounters(USER),
    ).resolves.toBeUndefined()
    // invalidate still runs even after the live-key delete fails.
    expect(distributedStore.delete).toHaveBeenCalledTimes(1)
  })
})

describe("parseLiveCount", () => {
  test("returns null for a missing or non-numeric field", async () => {
    const { parseLiveCount } = await import(
      "../src/quota-shared/live-counter-store"
    )
    expect(parseLiveCount(null)).toBeNull()
    expect(parseLiveCount("abc")).toBeNull()
  })

  test("clamps a negative counter to 0", async () => {
    const { parseLiveCount } = await import(
      "../src/quota-shared/live-counter-store"
    )
    expect(parseLiveCount("-3")).toBe(0)
  })

  test("floors a fractional counter to an integer", async () => {
    const { parseLiveCount } = await import(
      "../src/quota-shared/live-counter-store"
    )
    expect(parseLiveCount("4.9")).toBe(4)
    expect(parseLiveCount("7")).toBe(7)
  })
})

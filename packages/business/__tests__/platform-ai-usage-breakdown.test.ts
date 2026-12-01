import { beforeEach, describe, expect, test, vi } from "vitest"

const redis = vi.hoisted(() => {
  const store = new Map<string, Map<string, string>>()
  const pipeline = {
    hincrby: vi.fn((key: string, field: string, value: number) => {
      const target = store.get(key) ?? new Map<string, string>()
      target.set(field, String(Number(target.get(field) ?? 0) + value))
      store.set(key, target)
      return pipeline
    }),
    exec: vi.fn(() => Promise.resolve([])),
  }
  const client = {
    pipeline: () => pipeline,
    exists: vi.fn((key: string) => Promise.resolve(store.has(key) ? 1 : 0)),
    rename: vi.fn((from: string, to: string) => {
      const source = store.get(from)
      if (!source) {
        return Promise.reject(new Error("ERR no such key"))
      }
      store.set(to, source)
      store.delete(from)
      return Promise.resolve("OK")
    }),
    hgetall: vi.fn((key: string) =>
      Promise.resolve(Object.fromEntries(store.get(key) ?? [])),
    ),
    del: vi.fn((key: string) => {
      store.delete(key)
      return Promise.resolve(1)
    }),
  }
  return { client, store, pipeline }
})
const lock = vi.hoisted(() => ({
  held: false,
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: () => Promise.resolve(redis.client) },
  distributedLock: {
    runExclusive: vi.fn(async ({ fn }: { fn: () => Promise<unknown> }) => {
      if (lock.held) {
        throw Object.assign(new Error("lock"), {
          key: "platform-ai-usage:flush",
        })
      }
      return await fn()
    }),
  },
  isLockAcquisitionError: (err: unknown, key?: string) =>
    typeof err === "object" &&
    err !== null &&
    "key" in err &&
    (key === undefined || (err as { key: string }).key === key),
}))
const repo = vi.hoisted(() => ({
  addDailyCounts: vi.fn(async () => undefined),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiUsageRepository: repo,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { platformAiUsageBreakdown } = await import(
  "../src/ai-platform-credential/usage-breakdown"
)

const dims = {
  ownerId: "owner-1",
  credentialId: "cred-1",
  chargeMode: "platform",
  provider: "openai",
  model: "gpt-5",
  capability: "chat",
} as const
const at = new Date("2026-12-02T10:00:00.000Z")

beforeEach(() => {
  vi.clearAllMocks()
  redis.store.clear()
  lock.held = false
})

describe("platformAiUsageBreakdown", () => {
  test("flush folds all pending counters of the same key into one daily row", async () => {
    await platformAiUsageBreakdown.record(
      dims,
      { chargedRequests: 1, deductionTotal: 5 },
      at,
    )
    await platformAiUsageBreakdown.record(
      dims,
      { chargedRequests: 1, unknownRequests: 1, deductionTotal: 5 },
      at,
    )
    await platformAiUsageBreakdown.record(dims, { releasedRequests: 1 }, at)
    await platformAiUsageBreakdown.record(
      { ...dims, model: "gpt-5-mini" },
      { chargedRequests: 1, deductionTotal: 2 },
      at,
    )

    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(2)

    const [rows] = repo.addDailyCounts.mock.calls[0] as unknown as [
      Record<string, unknown>[],
    ]
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual({
      day: "2026-12-02",
      ...dims,
      chargedRequests: 2,
      releasedRequests: 1,
      unknownRequests: 1,
      deductionTotal: 10,
    })
    expect(rows).toContainEqual({
      day: "2026-12-02",
      ...dims,
      model: "gpt-5-mini",
      chargedRequests: 1,
      releasedRequests: 0,
      unknownRequests: 0,
      deductionTotal: 2,
    })
    expect(redis.store.size).toBe(0)
  })

  test("an empty hash writes nothing", async () => {
    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(0)
    expect(repo.addDailyCounts).not.toHaveBeenCalled()
  })

  test("a batch left by a crashed flush is finished before new counters", async () => {
    redis.store.set(
      "platform-ai-usage:flushing",
      new Map([
        [
          JSON.stringify([
            "2026-12-01",
            "owner-1",
            "cred-1",
            "platform",
            "openai",
            "gpt-5",
            "chat",
            "chargedRequests",
          ]),
          "7",
        ],
      ]),
    )
    await platformAiUsageBreakdown.record(dims, { chargedRequests: 1 }, at)

    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(1)
    expect(redis.store.has("platform-ai-usage:pending")).toBe(true)
    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(1)
    expect(repo.addDailyCounts).toHaveBeenCalledTimes(2)
  })

  test("a malformed field is skipped, the rest is written", async () => {
    redis.store.set(
      "platform-ai-usage:pending",
      new Map([
        ["not json", "1"],
        [
          JSON.stringify([
            "2026-12-02",
            "owner-1",
            "cred-1",
            "platform",
            "openai",
            "gpt-5",
            "chat",
            "deductionTotal",
          ]),
          "5",
        ],
      ]),
    )
    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(1)
  })

  test("a held lock skips the tick without touching Redis", async () => {
    lock.held = true
    await platformAiUsageBreakdown.record(dims, { chargedRequests: 1 }, at)
    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(0)
    expect(repo.addDailyCounts).not.toHaveBeenCalled()
    expect(redis.store.has("platform-ai-usage:pending")).toBe(true)
  })

  test("a failed upsert keeps the batch for the next flush", async () => {
    await platformAiUsageBreakdown.record(dims, { chargedRequests: 1 }, at)
    repo.addDailyCounts.mockRejectedValueOnce(new Error("db down"))
    await expect(platformAiUsageBreakdown.flush()).rejects.toThrow("db down")
    expect(redis.store.has("platform-ai-usage:flushing")).toBe(true)
    await expect(platformAiUsageBreakdown.flush()).resolves.toBe(1)
    expect(redis.store.has("platform-ai-usage:flushing")).toBe(false)
  })

  test("record never throws when Redis fails", async () => {
    redis.pipeline.exec.mockRejectedValueOnce(new Error("redis down"))
    await expect(
      platformAiUsageBreakdown.record(dims, { chargedRequests: 1 }, at),
    ).resolves.toBeUndefined()
  })
})

import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { userModel: { findFirst: vi.fn(async () => ({ tenantId: "1" })) } },
  },
}))
vi.mock("@chatbotx.io/database/schema", () => ({ ROOT_TENANT_ID: "1" }))
vi.mock("@chatbotx.io/analytics", () => ({
  macAnalyticsService: {},
  macTrackingService: {},
}))
vi.mock("../src/workspace-usage/service", () => ({ workspaceUsageService: {} }))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {},
  withCache: vi.fn(async (_key: string, fn: () => unknown) => fn()),
}))
const tenantService = {
  findByOwner: vi.fn(async () => undefined as unknown),
  findById: vi.fn(async () => undefined as unknown),
}
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

type Row = {
  userId: string
  botMessagesLimit: number | null
  botMessagesUsed: number
  monthlyBotMessagesLimit: number | null
  monthlyBotMessagesUsed: number
  monthlyBotMessagesPeriodStart: Date | null
}
const rows = new Map<string, Row>()
/** The fake live counters, keyed `userId:metric`. */
const live = new Map<string, number>()
const committed: [string, number][] = []
const refunded: [string, number, string | null][] = []
const state = {
  redisDown: false,
  commitFailsFor: undefined as string | undefined,
}

const liveKey = (userId: string, metric: string) => `${userId}:${metric}`

const limitAndUsed = (row: Row | null, metric: string) => {
  if (!row) {
    return { limit: null, used: 0 }
  }
  if (metric === "botMessages") {
    return { limit: row.botMessagesLimit, used: row.botMessagesUsed }
  }
  return {
    limit: row.monthlyBotMessagesLimit,
    used: row.monthlyBotMessagesUsed,
  }
}

const userQuotaService = {
  getForUser: vi.fn((id: string) => Promise.resolve(rows.get(id) ?? null)),
  limitAndUsed: vi.fn(limitAndUsed),
  admitSurchargeLive: vi.fn(
    (
      userId: string,
      metric: string,
      limit: number | null,
      { count, headroom }: { count: number; headroom: number },
    ) => {
      if (state.redisDown) {
        return Promise.reject(new Error("redis down"))
      }
      const key = liveKey(userId, metric)
      const current = live.get(key) ?? 0
      if (limit !== null && current + count + headroom > limit) {
        return Promise.resolve(null)
      }
      live.set(key, current + count)
      return Promise.resolve(current + count)
    },
  ),
  decrementLiveIfPresent: vi.fn(
    (userId: string, metric: string, count: number) => {
      const key = liveKey(userId, metric)
      live.set(key, Math.max(0, (live.get(key) ?? 0) - count))
      return Promise.resolve()
    },
  ),
  commitSurcharge: vi.fn((userId: string, count: number) => {
    if (state.commitFailsFor === userId) {
      return Promise.reject(new Error("db down"))
    }
    committed.push([userId, count])
    return Promise.resolve()
  }),
  releaseSurcharge: vi.fn(
    (userId: string, count: number, period: string | null) => {
      refunded.push([userId, count, period])
      return Promise.resolve()
    },
  ),
}
vi.mock("../src/user-quota/service", () => ({ userQuotaService }))

const { quotaEnforcementService } = await import(
  "../src/quota-enforcement/service"
)

const row = (userId: string, patch: Partial<Row> = {}): Row => ({
  userId,
  botMessagesLimit: null,
  botMessagesUsed: 0,
  monthlyBotMessagesLimit: null,
  monthlyBotMessagesUsed: 0,
  monthlyBotMessagesPeriodStart: null,
  ...patch,
})

/** Seeds the live counters from the row, like a cold seed from the DB. */
const seedLive = (r: Row) => {
  live.set(liveKey(r.userId, "botMessages"), r.botMessagesUsed)
  live.set(liveKey(r.userId, "monthlyBotMessages"), r.monthlyBotMessagesUsed)
}

const admit = (
  targets: { userId: string; level: "user" | "pool" }[],
  whenUnlimited: "consume" | "refuse" | "skip",
  count = 5,
) =>
  quotaEnforcementService.admitSurcharge({
    targets,
    count,
    headroom: 1,
    whenUnlimited,
  })

beforeEach(() => {
  rows.clear()
  live.clear()
  committed.length = 0
  refunded.length = 0
  state.redisDown = false
  state.commitFailsFor = undefined
  vi.clearAllMocks()
})

describe("platform AI surcharge admitted on the live counters", () => {
  const user = [{ userId: "u1", level: "user" as const }]

  test("exactly count units left is refused; count + headroom is admitted (headroom never charged)", async () => {
    const full = row("u1", { botMessagesLimit: 10, botMessagesUsed: 5 })
    rows.set("u1", full)
    seedLive(full)
    await expect(admit(user, "refuse")).resolves.toEqual({
      ok: false,
      level: "user",
    })
    expect(committed).toEqual([])

    const roomy = row("u1", { botMessagesLimit: 10, botMessagesUsed: 4 })
    rows.set("u1", roomy)
    seedLive(roomy)
    await expect(admit(user, "refuse")).resolves.toEqual({
      ok: true,
      consumed: true,
      quotaPeriods: [{ userId: "u1", monthlyPeriodStart: null }],
    })
    expect(committed).toEqual([["u1", 5]])
    expect(live.get("u1:botMessages")).toBe(9)
  })

  test("enough lifetime but not monthly charges nothing and takes the live unit back", async () => {
    const r = row("u1", {
      botMessagesLimit: 100,
      monthlyBotMessagesLimit: 5,
      monthlyBotMessagesUsed: 1,
    })
    rows.set("u1", r)
    seedLive(r)
    await expect(admit(user, "consume")).resolves.toMatchObject({ ok: false })
    expect(committed).toEqual([])
    expect(live.get("u1:botMessages")).toBe(0)
  })

  test("mixed quota (finite lifetime, null monthly) is not 'unlimited': checked on lifetime, both counted", async () => {
    const r = row("u1", { botMessagesLimit: 100 })
    rows.set("u1", r)
    seedLive(r)
    await expect(admit(user, "refuse")).resolves.toMatchObject({
      ok: true,
      consumed: true,
    })
    expect(live.get("u1:botMessages")).toBe(5)
    expect(live.get("u1:monthlyBotMessages")).toBe(5)
  })

  test("fully unlimited: refuse (cloud platform), skip (self-hosted), consume (sub-account)", async () => {
    rows.set("u1", row("u1"))
    await expect(admit(user, "refuse")).resolves.toMatchObject({ ok: false })
    await expect(admit(user, "skip")).resolves.toEqual({
      ok: true,
      consumed: false,
    })
    expect(committed).toEqual([])
    await expect(admit(user, "consume")).resolves.toMatchObject({
      ok: true,
      consumed: true,
    })
    expect(committed).toEqual([["u1", 5]])
  })

  test("pooled: the exhausted pool refuses and neither level keeps a live unit", async () => {
    const owner = row("owner", { botMessagesLimit: 3 })
    const sub = row("sub", { botMessagesLimit: 100 })
    rows.set("owner", owner)
    rows.set("sub", sub)
    seedLive(owner)
    seedLive(sub)
    await expect(
      admit(
        [
          { userId: "owner", level: "pool" },
          { userId: "sub", level: "user" },
        ],
        "consume",
      ),
    ).resolves.toEqual({ ok: false, level: "pool" })
    expect(committed).toEqual([])
    expect(live.get("sub:botMessages")).toBe(0)
  })

  test("a refusal at the second level takes back what the first level admitted", async () => {
    const owner = row("owner", { botMessagesLimit: 100 })
    const sub = row("sub", { botMessagesLimit: 3 })
    rows.set("owner", owner)
    rows.set("sub", sub)
    seedLive(owner)
    seedLive(sub)
    await expect(
      admit(
        [
          { userId: "owner", level: "pool" },
          { userId: "sub", level: "user" },
        ],
        "consume",
      ),
    ).resolves.toEqual({ ok: false, level: "user" })
    expect(live.get("owner:botMessages")).toBe(0)
    expect(live.get("owner:monthlyBotMessages")).toBe(0)
  })

  test("snapshots each level's monthly cycle, pool → row order", async () => {
    const start = new Date("2026-12-01T00:00:00.000Z")
    rows.set(
      "owner",
      row("owner", {
        botMessagesLimit: 100,
        monthlyBotMessagesPeriodStart: start,
      }),
    )
    rows.set("sub", row("sub", { botMessagesLimit: 100 }))
    await expect(
      admit(
        [
          { userId: "owner", level: "pool" },
          { userId: "sub", level: "user" },
        ],
        "consume",
      ),
    ).resolves.toEqual({
      ok: true,
      consumed: true,
      quotaPeriods: [
        { userId: "owner", monthlyPeriodStart: start.toISOString() },
        { userId: "sub", monthlyPeriodStart: null },
      ],
    })
    expect(committed).toEqual([
      ["owner", 5],
      ["sub", 5],
    ])
  })

  test("Redis down: falls back to the cached DB usage (soft gate), nothing live to take back", async () => {
    state.redisDown = true
    rows.set("u1", row("u1", { botMessagesLimit: 10, botMessagesUsed: 5 }))
    await expect(admit(user, "refuse")).resolves.toEqual({
      ok: false,
      level: "user",
    })
    rows.set("u1", row("u1", { botMessagesLimit: 10, botMessagesUsed: 1 }))
    await expect(admit(user, "refuse")).resolves.toMatchObject({
      ok: true,
      consumed: true,
    })
    expect(committed).toEqual([["u1", 5]])
  })

  test("a failing durable write refunds the levels already committed, takes back the rest, and rethrows", async () => {
    const owner = row("owner", { botMessagesLimit: 100 })
    const sub = row("sub", { botMessagesLimit: 100 })
    rows.set("owner", owner)
    rows.set("sub", sub)
    seedLive(owner)
    seedLive(sub)
    state.commitFailsFor = "sub"
    await expect(
      admit(
        [
          { userId: "owner", level: "pool" },
          { userId: "sub", level: "user" },
        ],
        "consume",
      ),
    ).rejects.toThrow("db down")
    expect(refunded).toEqual([["owner", 5, null]])
    expect(live.get("sub:botMessages")).toBe(0)
    expect(live.get("sub:monthlyBotMessages")).toBe(0)
  })

  test("a failure building the cycle snapshot takes back every admitted unit and writes nothing", async () => {
    const owner = row("owner", { botMessagesLimit: 100 })
    const sub = row("sub", { botMessagesLimit: 100 })
    // A cached row whose date came back as a string: `.toISOString()` throws.
    owner.monthlyBotMessagesPeriodStart = "2026-12-01T00:00:00.000Z" as never
    rows.set("owner", owner)
    rows.set("sub", sub)
    seedLive(owner)
    seedLive(sub)
    await expect(
      admit(
        [
          { userId: "owner", level: "pool" },
          { userId: "sub", level: "user" },
        ],
        "consume",
      ),
    ).rejects.toThrow()
    expect(committed).toEqual([])
    for (const id of ["owner", "sub"]) {
      expect(live.get(`${id}:botMessages`)).toBe(0)
      expect(live.get(`${id}:monthlyBotMessages`)).toBe(0)
    }
  })

  test("userOnly targets never include the pool", async () => {
    tenantService.findByOwner.mockResolvedValue({ id: "t1" })
    await expect(
      quotaEnforcementService.resolveSurchargeTargets({
        userId: "sub",
        level: "userOnly",
      }),
    ).resolves.toEqual([{ userId: "sub", level: "user" }])
    expect(tenantService.findById).not.toHaveBeenCalled()
  })

  test("release refunds every level with its own cycle snapshot, isolating a failure", async () => {
    userQuotaService.releaseSurcharge.mockRejectedValueOnce(new Error("boom"))
    await quotaEnforcementService.releaseSurcharge({
      quotaPeriods: [
        { userId: "a", monthlyPeriodStart: "2026-11-01T00:00:00.000Z" },
        { userId: "b", monthlyPeriodStart: null },
      ],
      count: 4,
    })
    expect(userQuotaService.releaseSurcharge).toHaveBeenCalledTimes(2)
    expect(refunded).toEqual([["b", 4, null]])
  })
})

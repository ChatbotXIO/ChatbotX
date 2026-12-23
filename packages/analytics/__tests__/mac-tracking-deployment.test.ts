import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("../src/repositories/postgres/mac.repository", () => ({
  macRepository: {},
  workspaceMacKey: () => "k",
}))

const distributedStore = {
  incrementCounter: vi.fn(async () => undefined),
  getAll: vi.fn(async () => ({}) as Record<string, unknown>),
  putMany: vi.fn(async () => undefined),
}
/** Redis hashes by key, driven by a model of `LIVE_COUNTER_APPLY_LUA`. */
const hashes = new Map<string, Map<string, string>>()
const hashOf = (key: string) => {
  let h = hashes.get(key)
  if (!h) {
    h = new Map()
    hashes.set(key, h)
  }
  return h
}
const cacheClient = {
  hsetnx: vi.fn((key: string, field: string, value: string) => {
    if (hashOf(key).has(field)) {
      return Promise.resolve(0)
    }
    hashOf(key).set(field, value)
    return Promise.resolve(1)
  }),
  eval: vi.fn(
    (
      _script: string,
      _keys: number,
      key: string,
      periodIso: string,
      field: string,
      _op: string,
      count: string,
    ) => {
      const h = hashOf(key)
      const marker = h.get("periodStart")
      if (periodIso !== "" && marker !== undefined && marker !== periodIso) {
        h.set("mac", "0")
        h.set("monthlyBotMessages", "0")
        h.set("periodStart", periodIso)
      }
      const current = h.get(field)
      if (current === undefined) {
        return Promise.resolve([-1, 0])
      }
      const next = Number(current) + Number(count)
      h.set(field, String(next))
      return Promise.resolve([1, next])
    },
  ),
}
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore,
  bloomFilter: {},
  cacheConnections: { useExisting: vi.fn(async () => cacheClient) },
}))

function currentMonth(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

/** Rows the owner lookup (`workspaceMember` LEFT JOIN `userQuota`) answers. */
const ownerRows = vi.hoisted(() => ({
  rows: [] as {
    workspaceId: string
    userId: string
    periodStart: Date | null
    createdAt?: Date
  }[],
}))
const selectChain = {
  from: vi.fn(() => selectChain),
  leftJoin: vi.fn(() => selectChain),
  innerJoin: vi.fn(() => selectChain),
  where: vi.fn(() => selectChain),
  limit: vi.fn(async () => ownerRows.rows),
}
const db = {
  select: vi.fn(() => selectChain),
  query: {
    userQuotaModel: { findFirst: vi.fn(async () => ({ macUsed: 1 })) },
  },
}
const deploymentQuotaRepository = {
  find: vi.fn(
    async () =>
      ({ macUsed: 40, periodStart: currentMonth() }) as {
        macUsed: number
        periodStart: Date | null
      },
  ),
}
vi.mock("@chatbotx.io/database/repositories/deployment-quota", () => ({
  deploymentQuotaRepository,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db,
  and: vi.fn(),
  eq: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  userQuotaModel: {},
  workspaceMemberModel: {},
  userModel: {},
  tenantModel: {},
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

const { MacTrackingService } = await import(
  "../src/services/mac-tracking.service"
)

type QuotaContext = {
  userId: string
  account: {
    periodStart: Date | null
    periodEnd: Date | null
    createdAt: Date
    usageStart: Date | null
  }
  pool: null
  ownerMetered: boolean
}

const account = (periodStart: Date) => ({
  periodStart,
  periodEnd: null,
  createdAt: periodStart,
  usageStart: null,
})

type IncrementCaches = (
  deltas: { workspaceMacId: string; count: number }[],
  workspaceIdByMacId: Map<string, string>,
  contextByWorkspace: Map<string, QuotaContext>,
) => Promise<void>

const incrementCaches = (user2Metered = true) =>
  (
    new MacTrackingService() as unknown as { incrementCaches: IncrementCaches }
  ).incrementCaches(
    [
      { workspaceMacId: "m-1", count: 2 },
      { workspaceMacId: "m-2", count: 3 },
    ],
    new Map([
      ["m-1", "ws-1"],
      ["m-2", "ws-2"],
    ]),
    new Map([
      [
        "ws-1",
        {
          userId: "user-1",
          account: account(new Date()),
          pool: null,
          ownerMetered: true,
        },
      ],
      [
        "ws-2",
        {
          userId: "user-2",
          account: account(new Date()),
          pool: null,
          ownerMetered: user2Metered,
        },
      ],
    ]),
  )

const DEPLOYMENT_KEY = "deployment-quota-live:deployment"

describe("MacTrackingService deployment MAC live counter", () => {
  const edition = process.env.NEXT_PUBLIC_EDITION

  beforeEach(() => {
    vi.clearAllMocks()
    hashes.clear()
  })

  afterEach(() => {
    process.env.NEXT_PUBLIC_EDITION = edition
  })

  test("enterprise increments the deployment key by the total, seeded from DeploymentQuota", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"

    await incrementCaches()

    expect(deploymentQuotaRepository.find).toHaveBeenCalledTimes(1)
    expect(cacheClient.hsetnx).toHaveBeenCalledWith(DEPLOYMENT_KEY, "mac", "40")
    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("45")
    // Per-user increments are unchanged (their seed is the user row's 1).
    expect(hashOf("user-quota-live:user-1").get("mac")).toBe("3")
    expect(hashOf("user-quota-live:user-2").get("mac")).toBe("4")
  })

  test("a cold seed also seeds the month marker (B7)", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"

    await incrementCaches()

    expect(hashOf(DEPLOYMENT_KEY).get("periodStart")).toBe(
      currentMonth().toISOString(),
    )
    // A per-user hash has no month marker.
    expect(hashOf("user-quota-live:user-1").has("periodStart")).toBe(false)
  })

  test("an owner metered at the deployment only keeps no live counter (B5)", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"

    await incrementCaches(false)

    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("45")
    expect(hashOf("user-quota-live:user-1").get("mac")).toBe("3")
    expect(hashes.has("user-quota-live:user-2")).toBe(false)
  })

  test("a warm counter increments in one round trip", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    hashOf(DEPLOYMENT_KEY).set("mac", "10")
    hashOf(DEPLOYMENT_KEY).set("periodStart", currentMonth().toISOString())

    await incrementCaches()

    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("15")
    expect(deploymentQuotaRepository.find).not.toHaveBeenCalled()
  })

  test("a counter still marked last month restarts at 0 for this month", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    const lastMonth = new Date(currentMonth())
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1)
    hashOf(DEPLOYMENT_KEY).set("mac", "900")
    hashOf(DEPLOYMENT_KEY).set("monthlyBotMessages", "50")
    hashOf(DEPLOYMENT_KEY).set("periodStart", lastMonth.toISOString())

    await incrementCaches()

    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("5")
    expect(hashOf(DEPLOYMENT_KEY).get("monthlyBotMessages")).toBe("0")
    expect(hashOf(DEPLOYMENT_KEY).get("periodStart")).toBe(
      currentMonth().toISOString(),
    )
  })

  test("a cold seed from a row still on last month starts at 0", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    deploymentQuotaRepository.find.mockResolvedValueOnce({
      macUsed: 900,
      periodStart: new Date("2020-01-01T00:00:00.000Z"),
    })

    await incrementCaches()

    expect(cacheClient.hsetnx).toHaveBeenCalledWith(DEPLOYMENT_KEY, "mac", "0")
    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("5")
  })

  test("outside enterprise the deployment key is never touched", async () => {
    process.env.NEXT_PUBLIC_EDITION = "community"

    await incrementCaches()

    expect(deploymentQuotaRepository.find).not.toHaveBeenCalled()
    expect(hashes.has(DEPLOYMENT_KEY)).toBe(false)
  })
})

type GetQuotaContexts = (
  workspaceIds: string[],
) => Promise<Map<string, QuotaContext>>

const getQuotaContexts = (workspaceIds: string[]) =>
  (
    new MacTrackingService() as unknown as {
      getQuotaContextByWorkspaceId: GetQuotaContexts
    }
  ).getQuotaContextByWorkspaceId(workspaceIds)

describe("MacTrackingService owner quota context", () => {
  const edition = process.env.NEXT_PUBLIC_EDITION
  const NOW = new Date("2026-11-17T10:30:00.000Z")
  const NOVEMBER = new Date("2026-11-01T00:00:00.000Z")

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    distributedStore.getAll.mockResolvedValue({})
  })

  afterEach(() => {
    vi.useRealTimers()
    process.env.NEXT_PUBLIC_EDITION = edition
  })

  test("enterprise: an owner with no UserQuota row is metered in the current UTC month, uncached", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    ownerRows.rows = [
      { workspaceId: "ws-1", userId: "owner-1", periodStart: null },
    ]

    const contexts = await getQuotaContexts(["ws-1"])

    // The quota row and tenant are LEFT JOINed, so the owner is found without
    // either.
    expect(selectChain.leftJoin).toHaveBeenCalledTimes(2)
    expect(contexts.get("ws-1")).toEqual({
      userId: "owner-1",
      account: account(NOVEMBER),
      pool: null,
      ownerMetered: false,
    })
    // The month flips at the boundary, so this context is never cached.
    expect(distributedStore.putMany).not.toHaveBeenCalled()
  })

  test("outside enterprise an owner with no UserQuota row has no context", async () => {
    process.env.NEXT_PUBLIC_EDITION = "community"
    ownerRows.rows = [
      { workspaceId: "ws-1", userId: "owner-1", periodStart: null },
    ]

    const contexts = await getQuotaContexts(["ws-1"])

    expect(contexts.has("ws-1")).toBe(false)
    expect(distributedStore.putMany).not.toHaveBeenCalled()
  })

  test("an owner with a UserQuota period keeps it and is cached, on enterprise too", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    const ownPeriod = new Date("2026-11-09T00:00:00.000Z")
    ownerRows.rows = [
      {
        workspaceId: "ws-1",
        userId: "owner-1",
        periodStart: ownPeriod,
        createdAt: ownPeriod,
      },
    ]

    const contexts = await getQuotaContexts(["ws-1"])

    expect(contexts.get("ws-1")).toEqual({
      userId: "owner-1",
      account: {
        periodStart: ownPeriod,
        periodEnd: undefined,
        createdAt: ownPeriod,
        usageStart: undefined,
      },
      pool: null,
      ownerMetered: true,
    })
    expect(distributedStore.putMany).toHaveBeenCalledWith([
      expect.objectContaining({
        value: {
          userId: "owner-1",
          account: {
            periodStart: ownPeriod.toISOString(),
            periodEnd: null,
            createdAt: ownPeriod.toISOString(),
            usageStart: null,
          },
          pool: null,
        },
      }),
    ])
  })
})

describe("MacTrackingService billing owner on a self-hosted deployment", () => {
  const edition = process.env.NEXT_PUBLIC_EDITION

  beforeEach(() => {
    vi.clearAllMocks()
    hashes.clear()
    distributedStore.getAll.mockResolvedValue({})
  })

  afterEach(() => {
    process.env.NEXT_PUBLIC_EDITION = edition
  })

  test("an owner with a UserQuota period counts on the deployment and their own counter", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    ownerRows.rows = [
      {
        workspaceId: "ws-1",
        userId: "user-1",
        periodStart: new Date(),
        createdAt: new Date(),
      },
    ]
    const contexts = await getQuotaContexts(["ws-1"])

    await (
      new MacTrackingService() as unknown as {
        incrementCaches: IncrementCaches
      }
    ).incrementCaches(
      [{ workspaceMacId: "m-1", count: 2 }],
      new Map([["m-1", "ws-1"]]),
      contexts,
    )

    expect(contexts.get("ws-1")?.ownerMetered).toBe(true)
    expect(hashOf(DEPLOYMENT_KEY).get("mac")).toBe("42")
    expect(hashOf("user-quota-live:user-1").get("mac")).toBe("3")
  })
})

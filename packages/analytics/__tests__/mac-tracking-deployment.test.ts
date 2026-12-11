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
const cacheClient = {
  hget: vi.fn(async () => null as string | null),
  hsetnx: vi.fn(async () => 1),
  hincrby: vi.fn(async () => 1),
}
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore,
  bloomFilter: {},
  cacheConnections: { useExisting: vi.fn(async () => cacheClient) },
}))

/** Rows the owner lookup (`workspaceMember` LEFT JOIN `userQuota`) answers. */
const ownerRows = vi.hoisted(() => ({
  rows: [] as {
    workspaceId: string
    userId: string
    periodStart: Date | null
  }[],
}))
const selectChain = {
  from: vi.fn(() => selectChain),
  leftJoin: vi.fn(() => selectChain),
  where: vi.fn(() => selectChain),
  limit: vi.fn(async () => ownerRows.rows),
}
const db = {
  select: vi.fn(() => selectChain),
  query: {
    userQuotaModel: { findFirst: vi.fn(async () => ({ macUsed: 1 })) },
    deploymentQuotaModel: { findFirst: vi.fn(async () => ({ macUsed: 40 })) },
  },
}
vi.mock("@chatbotx.io/database/client", () => ({
  db,
  and: vi.fn(),
  eq: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  userQuotaModel: {},
  workspaceMemberModel: {},
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

const { MacTrackingService } = await import(
  "../src/services/mac-tracking.service"
)

type IncrementCaches = (
  deltas: { workspaceMacId: string; count: number }[],
  workspaceIdByMacId: Map<string, string>,
  contextByWorkspace: Map<string, { userId: string; periodStart: Date }>,
) => Promise<void>

const incrementCaches = () =>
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
      ["ws-1", { userId: "user-1", periodStart: new Date() }],
      ["ws-2", { userId: "user-2", periodStart: new Date() }],
    ]),
  )

const DEPLOYMENT_KEY = "deployment-quota-live:deployment"

describe("MacTrackingService deployment MAC live counter", () => {
  const edition = process.env.NEXT_PUBLIC_EDITION

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env.NEXT_PUBLIC_EDITION = edition
  })

  test("enterprise increments the deployment key by the total, seeded from DeploymentQuota", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"

    await incrementCaches()

    expect(db.query.deploymentQuotaModel.findFirst).toHaveBeenCalledWith({
      where: { id: "deployment" },
      columns: { macUsed: true },
    })
    expect(cacheClient.hsetnx).toHaveBeenCalledWith(DEPLOYMENT_KEY, "mac", "40")
    expect(cacheClient.hincrby).toHaveBeenCalledWith(DEPLOYMENT_KEY, "mac", 5)
    // Per-user increments are unchanged.
    expect(cacheClient.hincrby).toHaveBeenCalledWith(
      "user-quota-live:user-1",
      "mac",
      2,
    )
    expect(cacheClient.hincrby).toHaveBeenCalledWith(
      "user-quota-live:user-2",
      "mac",
      3,
    )
  })

  test("outside enterprise the deployment key is never touched", async () => {
    process.env.NEXT_PUBLIC_EDITION = "community"

    await incrementCaches()

    expect(db.query.deploymentQuotaModel.findFirst).not.toHaveBeenCalled()
    for (const call of cacheClient.hincrby.mock.calls as unknown as [
      string,
    ][]) {
      expect(call[0]).not.toBe(DEPLOYMENT_KEY)
    }
  })
})

type GetQuotaContexts = (
  workspaceIds: string[],
) => Promise<Map<string, { userId: string; periodStart: Date }>>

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

    // The quota row is LEFT JOINed, so the owner is found without one.
    expect(selectChain.leftJoin).toHaveBeenCalledTimes(1)
    expect(contexts.get("ws-1")).toEqual({
      userId: "owner-1",
      periodStart: NOVEMBER,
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
      { workspaceId: "ws-1", userId: "owner-1", periodStart: ownPeriod },
    ]

    const contexts = await getQuotaContexts(["ws-1"])

    expect(contexts.get("ws-1")).toEqual({
      userId: "owner-1",
      periodStart: ownPeriod,
    })
    expect(distributedStore.putMany).toHaveBeenCalledWith([
      expect.objectContaining({
        value: { userId: "owner-1", periodStart: ownPeriod.toISOString() },
      }),
    ])
  })
})

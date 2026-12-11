import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("../src/repositories/postgres/mac.repository", () => ({
  macRepository: {},
  workspaceMacKey: () => "k",
}))

const distributedStore = {
  incrementCounter: vi.fn(async () => undefined),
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

const db = {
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

import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  networks: ["meta"] as string[],
  claimOk: true,
  ownedOk: true,
  read: vi.fn(),
  claim: vi.fn(),
  lockClaimedRows: vi.fn(),
  finish: vi.fn(),
  recordResult: vi.fn(),
  recordNetworkOutcome: vi.fn(),
  markAuthorizationLost: vi.fn(),
  reconcile: vi.fn(),
  upsertSeenAccounts: vi.fn(),
  syncAccessPaths: vi.fn(),
  ensureSyncStates: vi.fn(),
  parkSyncStatesExcept: vi.fn(),
  accounts: [] as unknown[],
  syncingWorkspaces: vi.fn(),
  metaDailyBudget: vi.fn(),
  claimKey: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    get: () => Promise.resolve(null),
    put: () => Promise.resolve(),
    claimKey: state.claimKey,
    releaseKeyIfOwner: () => Promise.resolve(true),
  },
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  resolveSyncCredentials: () =>
    Promise.resolve(
      new Map(state.networks.map((network) => [network, `cred-${network}`])),
    ),
}))
vi.mock("../src/ads-sync/insights/adapters", () => ({
  ADS_INSIGHTS_ADAPTERS: {
    meta: { hourlyLevel: "ad" },
    google: { hourlyLevel: "adSet" },
  },
}))
vi.mock("../src/ads-sync/insights/planning", () => ({
  insightLineIdOf: (accountId: string, kind: string) => `${accountId}:${kind}`,
  planInsightCadences: () => Promise.resolve(new Map()),
}))
vi.mock("../src/ads-sync/adapters", () => ({
  ADS_INVENTORY_ADAPTERS: {
    meta: {
      readAccounts: state.read,
      runOperations: 4,
      inventoryDailyBudget: state.metaDailyBudget,
    },
    google: {
      readAccounts: state.read,
      runOperations: 4,
      inventoryDailyBudget: () => Promise.resolve(600),
    },
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  DISCOVERY_PERIOD_MS: 6 * 60 * 60 * 1000,
  advertisingDiscoveryRepository: {
    claim: state.claim,
    lockClaimedRows: state.lockClaimedRows,
    heartbeat: () => Promise.resolve(true),
    finish: state.finish,
    recordResult: state.recordResult,
    recordNetworkOutcome: state.recordNetworkOutcome,
  },
  advertisingInventoryRepository: {
    listAccounts: () => Promise.resolve(state.accounts),
    listAccessPaths: () => Promise.resolve([]),
    getNextDiscoveryGeneration: () => Promise.resolve(7),
    upsertSeenAccounts: state.upsertSeenAccounts,
    syncAccessPaths: state.syncAccessPaths,
    markAuthorizationLost: state.markAuthorizationLost,
    reconcileAccessLifecycle: state.reconcile,
    ensureSyncStates: state.ensureSyncStates,
    parkSyncStatesExcept: state.parkSyncStatesExcept,
    countSyncingWorkspaces: state.syncingWorkspaces,
  },
}))

const { discoverWorkspace } = await import("../src/ads-sync/discovery")

const claim = { workspaceId: "w1", token: "t1" }
const listing = (over: object = {}) => ({
  accounts: [
    {
      accountKey: "act_1",
      name: "Shop",
      currency: "USD",
      timezone: "UTC",
      status: "active",
      providerStatus: "1",
      selected: true,
      access: [
        {
          authorizationKind: "facebookAdsWorkspace",
          authorizationId: "src-1",
          loginCustomerId: null,
        },
      ],
    },
  ],
  isComplete: true,
  verifiedAuthorizations: [{ kind: "facebookAdsWorkspace", id: "src-1" }],
  lostAuthorizations: [],
  failure: null,
  ...over,
})

beforeEach(() => {
  state.networks = ["meta"]
  state.accounts = []
  state.read.mockReset().mockResolvedValue(listing())
  state.claim.mockReset().mockResolvedValue(true)
  state.lockClaimedRows.mockReset().mockResolvedValue(true)
  state.finish.mockReset().mockResolvedValue(true)
  state.recordResult.mockReset()
  state.recordNetworkOutcome.mockReset()
  state.markAuthorizationLost.mockReset()
  state.reconcile.mockReset()
  state.upsertSeenAccounts
    .mockReset()
    .mockResolvedValue([{ id: "acc-1", accountKey: "act_1" }])
  state.syncAccessPaths.mockReset()
  state.ensureSyncStates.mockReset()
  state.parkSyncStatesExcept.mockReset()
  state.syncingWorkspaces.mockReset().mockResolvedValue(3)
  state.metaDailyBudget.mockReset().mockResolvedValue(600)
  state.claimKey.mockReset().mockResolvedValue(true)
})

describe("discoverWorkspace", () => {
  test("only the job that holds the workspace's queued token runs it", async () => {
    state.claim.mockResolvedValue(false)
    expect(await discoverWorkspace(claim)).toBe(false)
    expect(state.read).not.toHaveBeenCalled()
  })

  test("a complete listing never deletes an account: one it stopped showing only loses its access path", async () => {
    await discoverWorkspace(claim)
    expect(state.syncAccessPaths).toHaveBeenCalledWith(
      expect.objectContaining({
        verifiedAuthorizations: [{ kind: "facebookAdsWorkspace", id: "src-1" }],
      }),
      expect.anything(),
    )
    // The path-lost accounts become lostAccessCategory through the lifecycle reconcile; no delete step exists.
    expect(state.reconcile).toHaveBeenCalled()
  })

  test("a failed discovery records which authorization was lost (by its own id) and deletes nothing", async () => {
    state.read.mockResolvedValue(
      listing({
        accounts: [],
        failure: { category: "reconnectRequired" },
        lostAuthorizations: [{ kind: "googleAds", id: "int-9" }],
      }),
    )
    await discoverWorkspace(claim)
    expect(state.markAuthorizationLost).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "googleAds", id: "int-9" }),
      expect.anything(),
    )
    expect(state.upsertSeenAccounts).not.toHaveBeenCalled()
  })

  test("a takeover midway stops the run before it writes", async () => {
    state.lockClaimedRows.mockResolvedValue(false)
    expect(await discoverWorkspace(claim)).toBe(false)
    expect(state.upsertSeenAccounts).not.toHaveBeenCalled()
    expect(state.finish).not.toHaveBeenCalled()
  })

  test("only the networks the workspace resolves a credential for are discovered; with none, its rows are parked and nothing is read", async () => {
    await discoverWorkspace(claim)
    expect(state.read).toHaveBeenCalledTimes(1)
    state.read.mockClear()
    state.parkSyncStatesExcept.mockClear()
    state.networks = []
    await discoverWorkspace(claim)
    expect(state.read).not.toHaveBeenCalled()
    expect(state.parkSyncStatesExcept).toHaveBeenCalledWith(
      { workspaceId: "w1", keepAccountIds: [] },
      expect.anything(),
    )
  })

  test("with no account cap every eligible account is planned when the budget allows, and the most recently used gets the fastest cadence", async () => {
    const oldReportAt = new Date("2026-01-01T00:00:00Z")
    const recentReportAt = new Date("2026-12-24T00:00:00Z")
    state.accounts = Array.from({ length: 25 }, (_, index) => ({
      id: `acc-${index}`,
      network: "meta",
      lifecycle: "active",
      lastReportRequestedAt: index === 24 ? recentReportAt : oldReportAt,
    }))
    await discoverWorkspace(claim)
    const states = state.ensureSyncStates.mock.calls[0]?.[0].states as {
      advertisingAccountId: string
      cadenceMinutes: number | null
    }[]
    expect(states).toHaveLength(25)
    expect(states.every((row) => row.cadenceMinutes !== null)).toBe(true)
    const promoted = states.find((row) => row.advertisingAccountId === "acc-24")
    expect(promoted?.cadenceMinutes).not.toBeNull()
    expect(promoted?.cadenceMinutes).toBeLessThanOrEqual(
      Math.min(...states.map((row) => row.cadenceMinutes ?? 1440)),
    )
  })

  test("the budget, not a cap, decides: accounts it cannot fit wait with no cadence, most recently used first in line", async () => {
    // Room for ten daily runs (5 operations a day each).
    state.metaDailyBudget.mockResolvedValue(50)
    state.accounts = Array.from({ length: 25 }, (_, index) => ({
      id: `acc-${index}`,
      network: "meta",
      lifecycle: "active",
      lastReportRequestedAt: new Date(Date.UTC(2026, 0, 1 + index)),
    }))
    await discoverWorkspace(claim)
    const states = state.ensureSyncStates.mock.calls[0]?.[0].states as {
      advertisingAccountId: string
      cadenceMinutes: number | null
    }[]
    expect(states).toHaveLength(25)
    const planned = states.filter((row) => row.cadenceMinutes !== null)
    expect(planned).toHaveLength(10)
    expect(planned.map((row) => row.advertisingAccountId)).toContain("acc-24")
    expect(
      states.find((row) => row.advertisingAccountId === "acc-0")
        ?.cadenceMinutes,
    ).toBeNull()
  })

  test("a fleet count still being filled finishes the claim and comes due again in a minute, instead of stranding it as running", async () => {
    // A fresh process that has never seen a count, and cannot take the fill lock.
    vi.resetModules()
    const freshDiscovery = await import("../src/ads-sync/discovery")
    state.claimKey.mockRejectedValue(new Error("Connection is closed"))
    state.accounts = [
      {
        id: "acc-1",
        network: "meta",
        lifecycle: "active",
        lastReportRequestedAt: null,
      },
    ]
    expect(await freshDiscovery.discoverWorkspace(claim)).toBe(true)
    expect(state.syncingWorkspaces).not.toHaveBeenCalled()
    expect(state.ensureSyncStates).not.toHaveBeenCalled()
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    expect(nextDiscoveryAt.getTime() - Date.now()).toBeLessThanOrEqual(
      60 * 1000,
    )
  })

  test("a failed network ends the run sooner than a good one (retry in an hour, not six)", async () => {
    state.read.mockRejectedValue(new Error("down"))
    await discoverWorkspace(claim)
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    expect(nextDiscoveryAt.getTime() - Date.now()).toBeLessThan(
      2 * 60 * 60 * 1000,
    )
  })

  test("a listing that fails without naming an authorization (temporary error) is recorded as failed and tried again within the hour", async () => {
    state.read.mockResolvedValue(
      listing({
        accounts: [],
        verifiedAuthorizations: [],
        isComplete: false,
        failure: { category: "transient" },
      }),
    )
    await discoverWorkspace(claim)
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        network: "meta",
        errorCategory: "transient",
        waitReason: null,
      }),
      expect.anything(),
    )
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    expect(nextDiscoveryAt.getTime() - Date.now()).toBeLessThanOrEqual(
      60 * 60 * 1000,
    )
  })

  test("a listing the budget postponed keeps whose gate it was and comes back when the gate reopens", async () => {
    state.read.mockResolvedValue(
      listing({
        accounts: [],
        verifiedAuthorizations: [],
        isComplete: false,
        failure: {
          category: "throttled",
          retryAfterSeconds: 300,
          waitReason: "budget",
        },
      }),
    )
    await discoverWorkspace(claim)
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "throttled",
        waitReason: "budget",
      }),
      expect.anything(),
    )
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    const delayMs = nextDiscoveryAt.getTime() - Date.now()
    expect(delayMs).toBeGreaterThan(4 * 60 * 1000)
    expect(delayMs).toBeLessThanOrEqual(5 * 60 * 1000)
  })

  test("a listing that went through clears the network's last failure", async () => {
    await discoverWorkspace(claim)
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ errorCategory: null, waitReason: null }),
      expect.anything(),
    )
  })

  test("a partial listing (some lists could not be read now) writes what was read but stays failed and is retried within the hour, never in six", async () => {
    state.read.mockResolvedValue(
      listing({ isComplete: false, partialFailure: { category: "transient" } }),
    )
    await discoverWorkspace(claim)
    expect(state.upsertSeenAccounts).toHaveBeenCalled()
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ errorCategory: "transient", waitReason: null }),
      expect.anything(),
    )
    expect(state.recordNetworkOutcome).not.toHaveBeenCalledWith(
      expect.objectContaining({ errorCategory: null }),
      expect.anything(),
    )
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    expect(nextDiscoveryAt.getTime() - Date.now()).toBeLessThanOrEqual(
      60 * 60 * 1000,
    )
  })

  test("a partial listing held by closed gates keeps whose gate it was", async () => {
    state.read.mockResolvedValue(
      listing({
        isComplete: false,
        partialFailure: {
          category: "throttled",
          waitReason: "providerThrottled",
        },
      }),
    )
    await discoverWorkspace(claim)
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "throttled",
        waitReason: "providerThrottled",
      }),
      expect.anything(),
    )
  })

  test("the connection write runs under the claim, before anything else of the listing", async () => {
    const order: string[] = []
    state.lockClaimedRows.mockImplementation(() => {
      order.push("lock")
      return Promise.resolve(true)
    })
    const writeConnection = vi.fn(() => {
      order.push("connection")
      return Promise.resolve(true)
    })
    state.upsertSeenAccounts.mockImplementation(() => {
      order.push("accounts")
      return Promise.resolve([{ id: "acc-1", accountKey: "act_1" }])
    })
    state.read.mockResolvedValue(listing({ writeConnection }))
    await discoverWorkspace(claim)
    expect(order.slice(0, 3)).toEqual(["lock", "connection", "accounts"])
  })

  test("a listing of a grant replaced while it ran writes nothing (not even the outcome) and is tried again", async () => {
    state.read.mockResolvedValue(
      listing({ writeConnection: () => Promise.resolve(false) }),
    )
    expect(await discoverWorkspace(claim)).toBe(true)
    expect(state.recordNetworkOutcome).not.toHaveBeenCalled()
    expect(state.upsertSeenAccounts).not.toHaveBeenCalled()
    expect(state.syncAccessPaths).not.toHaveBeenCalled()
    const nextDiscoveryAt = state.finish.mock.calls[0]?.[0]
      .nextDiscoveryAt as Date
    expect(nextDiscoveryAt.getTime() - Date.now()).toBeLessThanOrEqual(
      60 * 60 * 1000,
    )
  })

  test("a crashed listing is recorded as failed, never read as fine", async () => {
    state.read.mockRejectedValue(new Error("down"))
    await discoverWorkspace(claim)
    expect(state.recordNetworkOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ errorCategory: "unknown" }),
      expect.anything(),
    )
  })
})

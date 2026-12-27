import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  networks: ["meta"] as string[],
  enabled: true,
  slices: [] as { gone: boolean; deleted: number; isEligible: boolean }[],
  deleted: [{ id: "a1", workspaceId: "w1" }] as unknown[],
  strandedCalls: [] as unknown[],
  tombstoneCalls: 0,
  clipCalls: [] as unknown[],
  seedCalls: 0,
  reconcileBatches: {} as Record<string, number[]>,
  reconcileCalls: [] as { network: string; credentialOwnerId: unknown }[],
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  listNetworksConfiguredAnywhere: () =>
    Promise.resolve(state.enabled ? state.networks : []),
  listEnabledNetworksForWorkspace: () =>
    Promise.resolve(state.enabled ? state.networks : []),
  isNetworkSyncEnabledForWorkspace: (_workspaceId: string, network: string) =>
    Promise.resolve(state.enabled && state.networks.includes(network)),
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { delete: () => Promise.resolve() },
}))
vi.mock("../src/ads-sync/discovery", () => ({ discoverWorkspace: vi.fn() }))
vi.mock("../src/ads-sync/inventory-run", () => ({ runInventory: vi.fn() }))
vi.mock("../src/ads-sync/insights/run", () => ({ runInsights: vi.fn() }))
vi.mock("../src/ads-sync/change-feed/change-poll", () => ({
  runChangePoll: vi.fn(),
}))
vi.mock("../src/ads-sync/planning", () => ({ refreshConsumerCounts: vi.fn() }))
vi.mock("@chatbotx.io/worker-config", () => ({
  adsSyncQueue: { add: vi.fn(), remove: vi.fn() },
  adsSyncInventoryJobId: vi.fn(),
  buildAdsSyncInventoryJob: vi.fn(),
  buildAdsSyncInsightsJob: vi.fn(),
  buildAdsSyncDiscoverJob: vi.fn(),
  buildAdsSyncChangesJob: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInsightRepository: {
    clipCoverage: (input: unknown) => {
      state.clipCalls.push(input)
      return Promise.resolve(0)
    },
  },
  advertisingChangeFeedRepository: {
    seedMissing: () => {
      state.seedCalls += 1
      return Promise.resolve(0)
    },
  },
  advertisingDiscoveryRepository: {
    seedMissing: () => Promise.resolve(0),
    pruneOrphans: () => Promise.resolve(0),
  },
  advertisingInventoryRepository: {
    listDeletedAccounts: () => Promise.resolve(state.deleted),
    reconcileCredentials: (input: {
      network: string
      credentialOwnerId: unknown
    }) => {
      state.reconcileCalls.push({
        network: input.network,
        credentialOwnerId: input.credentialOwnerId,
      })
      const moved = state.reconcileBatches[input.network]?.shift() ?? 0
      return Promise.resolve(
        Array.from({ length: moved }, () => ({
          workspaceId: "w1",
          previousCredentialId: "old",
          credentialId: "new",
          isUnplanned: false,
        })),
      )
    },
  },
  advertisingSyncRepository: {
    deleteOldJobs: () => Promise.resolve(0),
    deleteTombstoned: () => {
      state.tombstoneCalls += 1
      return Promise.resolve(0)
    },
    deleteAccountSlice: () =>
      Promise.resolve(
        state.slices.shift() ?? { gone: true, deleted: 0, isEligible: true },
      ),
    cancelStrandedJobs: (input: unknown) => {
      state.strandedCalls.push(input)
      return Promise.resolve(0)
    },
    getFleetMetrics: () => Promise.resolve(undefined),
    listRecentlySyncedWorkspaceIds: () => Promise.resolve([]),
  },
}))

const { adsSyncService } = await import("../src/ads-sync/service")

beforeEach(() => {
  state.networks = ["meta"]
  state.enabled = true
  state.slices = []
  state.strandedCalls = []
  state.tombstoneCalls = 0
  state.clipCalls = []
  state.seedCalls = 0
  state.reconcileBatches = {}
  state.reconcileCalls = []
})

describe("maintenance", () => {
  test("Google accounts whose first clean inventory pass is done are seeded into the change feed", async () => {
    await adsSyncService.maintain()
    expect(state.seedCalls).toBeGreaterThan(0)
  })

  test("an account that needs another slice is progress, not 'nothing done': the loop continues until it is gone", async () => {
    state.slices = [
      { gone: false, deleted: 500, isEligible: true },
      { gone: false, deleted: 500, isEligible: true },
      { gone: true, deleted: 7, isEligible: true },
    ]
    const result = await adsSyncService.maintain(
      new Date("2026-12-25T10:00:00Z"),
    )
    expect(state.slices).toHaveLength(0)
    expect(result.backlog).toBe(false)
  })

  test("an account that makes no progress yet is not gone (its rows are locked) is reported as backlog", async () => {
    state.slices = [{ gone: false, deleted: 0, isEligible: true }]
    const result = await adsSyncService.maintain(
      new Date("2026-12-25T10:00:00Z"),
    )
    expect(result.backlog).toBe(true)
  })

  test("an account discovery brought back before its slice is no longer to delete: no backlog", async () => {
    state.slices = [{ gone: false, deleted: 0, isEligible: false }]
    const result = await adsSyncService.maintain(
      new Date("2026-12-25T10:00:00Z"),
    )
    expect(result.backlog).toBe(false)
  })

  test("the networks that are switched off get their stranded jobs cancelled; with the kill switch off that is every network", async () => {
    await adsSyncService.maintain(new Date("2026-12-25T10:00:00Z"))
    expect(state.strandedCalls[0]).toMatchObject({
      networks: ["google", "tiktok"],
    })
    state.enabled = false
    state.strandedCalls = []
    await adsSyncService.maintain(new Date("2026-12-25T10:00:00Z"))
    expect(
      [...(state.strandedCalls[0] as { networks: string[] }).networks].sort(),
    ).toEqual(["google", "meta", "tiktok"])
  })

  test("every network's accounts left on a credential their workspace no longer resolves are moved, batch after batch, until a batch moves none", async () => {
    // A credential change's inline batches skipped locked rows or stopped at their cap: Meta has three batches left.
    state.reconcileBatches = { meta: [1000, 1000, 4] }
    const result = await adsSyncService.maintain(
      new Date("2026-12-25T10:00:00Z"),
    )
    const metaCalls = state.reconcileCalls.filter(
      (call) => call.network === "meta",
    )
    expect(metaCalls).toHaveLength(4)
    expect(metaCalls.every((call) => call.credentialOwnerId === null)).toBe(
      true,
    )
    expect(
      [...new Set(state.reconcileCalls.map((call) => call.network))].sort(),
    ).toEqual(["google", "meta", "tiktok"])
    expect(result.backlog).toBe(false)
  })
})

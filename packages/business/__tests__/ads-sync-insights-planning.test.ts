import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  inventoryCadences: new Map<string, number | null>(),
  insightsBudget: 100_000 as number | null,
  hourlyLevel: "ad" as string | null,
  hourlyOn: true,
  insightsOn: true,
}))

vi.mock("../src/ads-sync/planning", () => ({
  planNetworkCadences: () => Promise.resolve(state.inventoryCadences),
  getConsumerCount: () => Promise.resolve(2),
  listEligibleAccounts: () => Promise.resolve([]),
}))
vi.mock("../src/ads-sync/adapters", () => ({
  ADS_INVENTORY_ADAPTERS: { meta: { runOperations: 4 } },
}))
vi.mock("../src/ads-sync/insights/adapters", () => ({
  ADS_INSIGHTS_ADAPTERS: {
    meta: {
      get hourlyLevel() {
        return state.hourlyLevel
      },
      insightsDailyBudget: () => Promise.resolve(state.insightsBudget),
    },
  },
}))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsInsightsEnabled: () => state.insightsOn,
  isAdsHourlyInsightsEnabled: () => state.hourlyOn,
}))

const { planInsightCadences, insightLineIdOf } = await import(
  "../src/ads-sync/insights/planning"
)

const account = (id: string, capabilities: Record<string, string> = {}) =>
  ({
    id,
    lastReportRequestedAt: null,
    capabilities,
  }) as never

const plan = (accounts: ReturnType<typeof account>[]) =>
  planInsightCadences({
    workspaceId: "w1",
    network: "meta",
    credentialId: "cred",
    accounts,
  })

beforeEach(() => {
  state.inventoryCadences = new Map([["a1", 60]])
  state.insightsBudget = 100_000
  state.hourlyLevel = "ad"
  state.hourlyOn = true
  state.insightsOn = true
})

describe("planInsightCadences", () => {
  test("every account gets a daily line and, where the network has hourly numbers, an hourly one", async () => {
    const cadences = await plan([account("a1")])
    expect(cadences.get(insightLineIdOf("a1", "insightsDaily"))).not.toBeNull()
    expect(cadences.get(insightLineIdOf("a1", "insightsHourly"))).not.toBeNull()
  })

  test("what the inventory plan spends is taken off the shared counter before insights plan", async () => {
    state.insightsBudget = 110
    state.inventoryCadences = new Map([["a1", 60]])
    const withInventory = await plan([account("a1")])
    state.inventoryCadences = new Map([["a1", null]])
    const withoutInventory = await plan([account("a1")])
    expect(withInventory.get("a1:insightsDaily")).toBeNull()
    expect(withoutInventory.get("a1:insightsDaily")).not.toBeNull()
  })

  test("an account marked hourly-unavailable, a network without hourly and the hourly switch plan no hourly line", async () => {
    expect(
      (await plan([account("a1", { hourlyInsights: "unavailable" })])).has(
        "a1:insightsHourly",
      ),
    ).toBe(false)
    state.hourlyLevel = null
    expect((await plan([account("a1")])).has("a1:insightsHourly")).toBe(false)
    state.hourlyLevel = "ad"
    state.hourlyOn = false
    expect((await plan([account("a1")])).has("a1:insightsHourly")).toBe(false)
  })

  test("with the insights switch off every line waits", async () => {
    state.insightsOn = false
    const cadences = await plan([account("a1")])
    expect([...cadences.values()].every((cadence) => cadence === null)).toBe(
      true,
    )
  })
})

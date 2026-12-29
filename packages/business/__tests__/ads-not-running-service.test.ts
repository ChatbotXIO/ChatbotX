import type { TreeEntityRow } from "@chatbotx.io/database/repositories"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listLevel: vi.fn(),
  listStates: vi.fn(),
  selection: vi.fn(),
  hiddenFeatures: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingTreeRepository: { listLevel: mocks.listLevel },
  advertisingSyncRepository: { listStates: mocks.listStates },
}))
vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: { getAdAccountSelection: mocks.selection },
}))
vi.mock("../src/ads-analytics/network-visibility", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/ads-analytics/network-visibility")
  >()),
  resolveWorkspaceHiddenFeatures: mocks.hiddenFeatures,
}))

const { adsNotRunningService } = await import("../src/ads-not-running/service")
const { explainNotRunningInputSchema } = await import(
  "../src/ads-not-running/schema"
)

const NOW = new Date("2026-12-20T12:00:00Z")

const row = (over: Partial<TreeEntityRow> = {}): TreeEntityRow => ({
  id: "30",
  key: "a1",
  level: "ad",
  network: "meta",
  name: "Ad",
  status: "paused",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ADSET_PAUSED",
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  tombstonedAt: null,
  lastSeenAt: new Date("2026-12-20T11:00:00Z"),
  providerCreatedAt: null,
  providerUpdatedAt: null,
  account: {
    id: "1",
    accountKey: "act_1",
    name: "Shop",
    currency: "USD",
    timezone: "UTC",
    lifecycle: "active",
    status: "active",
  },
  campaignKey: "c1",
  adSetKey: "s1",
  campaignId: "10",
  adSetId: "20",
  settings: null,
  ...over,
})

const byId = (rows: Record<string, TreeEntityRow>) =>
  mocks.listLevel.mockImplementation(
    (query: { entityId: string; level: string }) => {
      const found = rows[`${query.level}:${query.entityId}`]
      return Promise.resolve({
        rows: found ? [found] : [],
        total: found ? 1 : 0,
      })
    },
  )

beforeEach(() => {
  vi.resetAllMocks()
  mocks.hiddenFeatures.mockResolvedValue(new Set())
  mocks.selection.mockResolvedValue({ meta: null, tiktok: null })
  mocks.listStates.mockResolvedValue([])
})

describe("adsNotRunningService.explain", () => {
  test("reads the object and the campaign and ad set above it through the tree's visibility", async () => {
    byId({
      "ad:30": row(),
      "adSet:20": row({
        id: "20",
        level: "adSet",
        name: "Set",
        configuredStatus: "PAUSED",
        status: "paused",
        campaignId: "10",
        adSetId: null,
      }),
      "campaign:10": row({
        id: "10",
        level: "campaign",
        name: "Camp",
        status: "active",
        campaignId: null,
        adSetId: null,
      }),
    })
    const result = await adsNotRunningService.explain(
      { workspaceId: "w1", level: "ad", id: "30" },
      NOW,
    )
    expect(result.verdict).toBe("notDelivering")
    expect(result.reasons[0]).toMatchObject({
      code: "switchedOff",
      source: { level: "adSet", name: "Set" },
    })
    expect(result.lastSyncedAt).toBe("2026-12-20T11:00:00.000Z")
    expect(result.evaluatedAt).toBe(NOW.toISOString())
    const firstQuery = mocks.listLevel.mock.calls[0]?.[0]
    expect(firstQuery).toMatchObject({
      workspaceId: "w1",
      entityId: "30",
      presence: "all",
      status: "any",
      networks: ["meta", "google", "tiktok"],
    })
  })

  test("an unknown or hidden object is a 404", async () => {
    byId({})
    await expect(
      adsNotRunningService.explain(
        { workspaceId: "w1", level: "ad", id: "99" },
        NOW,
      ),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("a failing sync of the account is a stale-copy reason", async () => {
    byId({
      "campaign:10": row({
        id: "10",
        level: "campaign",
        status: "active",
        effectiveStatus: "ACTIVE",
        campaignId: null,
        adSetId: null,
      }),
    })
    mocks.listStates.mockResolvedValue([
      {
        status: "idle",
        cadenceMinutes: 60,
        nextSyncAt: null,
        lastRequestedAt: null,
        lastAttemptAt: null,
        lastSuccessAt: new Date("2026-12-20T10:00:00Z"),
        lastErrorCategory: "transient",
        lastHeartbeatAt: null,
      },
    ])
    const result = await adsNotRunningService.explain(
      { workspaceId: "w1", level: "campaign", id: "10" },
      NOW,
    )
    expect(result.reasons).toMatchObject([
      { code: "syncStale", syncHealth: "failing" },
    ])
    expect(mocks.listStates).toHaveBeenCalledWith({
      workspaceId: "w1",
      accountIds: ["1"],
    })
  })

  test("the tenant's hidden networks and the chosen accounts reach every lookup, ancestors included", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.google"]))
    mocks.selection.mockResolvedValue({ meta: ["act_1"], tiktok: null })
    byId({
      "ad:30": row(),
      "adSet:20": row({ id: "20", level: "adSet", adSetId: null }),
      "campaign:10": row({
        id: "10",
        level: "campaign",
        campaignId: null,
        adSetId: null,
      }),
    })
    await adsNotRunningService.explain(
      { workspaceId: "w1", level: "ad", id: "30" },
      NOW,
    )
    expect(mocks.listLevel).toHaveBeenCalledTimes(3)
    for (const [query] of mocks.listLevel.mock.calls) {
      expect(query).toMatchObject({
        workspaceId: "w1",
        networks: expect.not.arrayContaining(["google"]),
        accountScope: { meta: ["act_1"] },
      })
    }
  })

  test.each([
    "abc",
    "1.2",
    "",
    "9223372036854775808",
    "123456789012345678901",
  ])("the id %j is refused by validation, never thrown or sent to the database", (id) => {
    expect(
      explainNotRunningInputSchema.safeParse({ level: "ad", id }).success,
    ).toBe(false)
  })

  test("the largest bigint id is accepted", () => {
    expect(
      explainNotRunningInputSchema.safeParse({
        level: "ad",
        id: "9223372036854775807",
      }).success,
    ).toBe(true)
  })
})

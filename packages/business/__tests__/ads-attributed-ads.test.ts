import { beforeEach, describe, expect, test, vi } from "vitest"
import type { NetworkData } from "../src/ads-attribution/attributed-ads-network"

const mocks = vi.hoisted(() => ({
  countConversations: vi.fn(),
  countOrders: vi.fn(),
  countPhonesByRow: vi.fn(),
  countDistinctPhones: vi.fn(),
  getCountedSince: vi.fn(),
  findPhoneCountMode: vi.fn(),
  listTimezones: vi.fn(),
  listInboxes: vi.fn(),
  readNetworkData: vi.fn(),
}))

vi.mock(
  "@chatbotx.io/database/repositories/advertising-attribution-fact",
  () => ({
    LAST_TOUCH_7D_VERSION: "last_touch_7d_v1",
    attributedAdsFactRepository: {
      countConversations: mocks.countConversations,
      countOrders: mocks.countOrders,
      countPhonesByRow: mocks.countPhonesByRow,
      countDistinctPhones: mocks.countDistinctPhones,
    },
  }),
)
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: { get: mocks.getCountedSince },
}))
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findPhoneCountMode: mocks.findPhoneCountMode },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  workspaceRepository: { listTimezones: mocks.listTimezones },
  inboxRepository: { listIdentitiesByIds: mocks.listInboxes },
}))
vi.mock("../src/ads-attribution/attributed-ads-network", () => ({
  readNetworkData: mocks.readNetworkData,
}))

const { getAdsAttributedAds } = await import(
  "../src/ads-attribution/attributed-ads"
)

type MetaAd = NetworkData["metaAds"][number]

const metaAd = (overrides: Partial<MetaAd> & { adId: string }): MetaAd => ({
  adName: `Ad ${overrides.adId}`,
  campaignId: "mc1",
  campaignName: "Meta campaign",
  adSetId: null,
  adSetName: null,
  status: "active",
  providerStatus: "ACTIVE",
  hadDelivery: true,
  adAccountId: "act_1",
  currency: "USD",
  spend: 10,
  impressions: 1000,
  reach: null,
  clicks: 10,
  ctr: 1,
  cpc: 1,
  cpm: 10,
  messagingConversationsStarted: null,
  conversations: 99,
  costPerConversation: null,
  ...overrides,
})

const network = (overrides: Partial<NetworkData> = {}): NetworkData => ({
  metaAds: [],
  googleCampaigns: [],
  coverage: [],
  ...overrides,
})

const group = (
  overrides: Partial<{
    network: "meta" | "google" | "tiktok" | null
    adKey: string | null
    campaignId: string | null
  }>,
) => ({ network: "meta", adKey: "a1", campaignId: null, ...overrides })

const orderGroup = (
  overrides: Partial<ReturnType<typeof group>> & {
    newOrders?: number
    closedOrders?: number
    unknownOrders?: number
    revenue?: string
    currency?: string | null
  },
) => ({
  newOrders: 1,
  closedOrders: 1,
  unknownOrders: 0,
  revenue: "10",
  currency: "USD",
  ...group(overrides),
  ...overrides,
})

const phoneRow = (
  overrides: Partial<ReturnType<typeof group>> & {
    count: number
    storedCampaignId?: string | null
  },
) => ({ storedCampaignId: null, ...group(overrides), ...overrides })

const request = {
  workspaceId: "1",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-03T00:00:00Z",
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listTimezones.mockResolvedValue([{ id: "1", timezone: "UTC" }])
  mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
  mocks.findPhoneCountMode.mockResolvedValue(null)
  mocks.countConversations.mockResolvedValue([])
  mocks.countOrders.mockResolvedValue([])
  mocks.countPhonesByRow.mockResolvedValue([])
  mocks.countDistinctPhones.mockResolvedValue(0)
  mocks.readNetworkData.mockResolvedValue(network())
})

const ready = async (input: Record<string, unknown> = {}) => {
  const report = await getAdsAttributedAds({ ...request, ...input })
  if (report.state !== "ready") {
    throw new Error(`Expected a ready report, got ${report.state}`)
  }
  return report
}

describe("getAdsAttributedAds", () => {
  test("widens the range to whole workspace days and says so", async () => {
    mocks.listTimezones.mockResolvedValue([
      { id: "1", timezone: "Asia/Ho_Chi_Minh" },
    ])

    const report = await ready({
      from: "2026-12-01T09:30:00+07:00",
      to: "2026-12-02T10:00:00+07:00",
    })

    expect(report.effectiveRange).toEqual({
      from: "2026-11-30T17:00:00.000Z",
      to: "2026-12-02T17:00:00.000Z",
    })
    expect(report.expandedToWholeDays).toBe(true)
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-11-30T17:00:00.000Z"),
        to: new Date("2026-12-02T17:00:00.000Z"),
      }),
    )
  })

  test("a range of whole days is not widened", async () => {
    const report = await ready()

    expect(report.expandedToWholeDays).toBe(false)
    expect(report.effectiveRange).toEqual({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-03T00:00:00.000Z",
    })
  })

  test("unites the network's ads with our facts; an unknown ad is an ordinary row", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({ metaAds: [metaAd({ adId: "a1" })] }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1" }), count: 4 },
      { ...group({ adKey: "a2", campaignId: "stored" }), count: 2 },
      { ...group({ network: "google", adKey: null }), count: 1 },
    ])

    const report = await ready({ sortBy: "conversations" })

    expect(
      report.rows.map((row) => [row.key, row.conversations, row.campaignId]),
    ).toEqual([
      ["meta:a1", 4, "mc1"],
      ["meta:a2", 2, "stored"],
      ["google:", 1, null],
    ])
    const [known, factsOnly, unknown] = report.rows
    expect(known?.networkData).toMatchObject({ spend: 10, currency: "USD" })
    expect(known?.name).toBe("Ad a1")
    expect(factsOnly?.networkData).toBeNull()
    expect(unknown?.adKey).toBeNull()
    // The legacy count on the network's row is never used.
    expect(report.totals.conversations).toBe(7)
  })

  test("a campaign is the network's current one, else the click's, else unknown; phones are recounted per campaign", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        metaAds: [
          metaAd({ adId: "a1", campaignId: "now", spend: 5 }),
          metaAd({ adId: "a3", campaignId: "now", spend: 7 }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1", campaignId: "old" }), count: 3 },
      { ...group({ adKey: "a2", campaignId: "old" }), count: 2 },
      { ...group({ adKey: "a4", campaignId: null }), count: 1 },
    ])
    mocks.countPhonesByRow
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        phoneRow({ adKey: null, campaignId: "now", count: 2 }),
      ])

    const report = await ready({ level: "campaign", sortBy: "conversations" })

    // Per ad first (a plain count resolves campaigns), then per campaign.
    expect(mocks.countPhonesByRow).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        mode: "perMessage",
        grouping: { level: "ad" },
      }),
    )
    expect(mocks.countPhonesByRow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grouping: {
          level: "campaign",
          campaignOfAd: [
            { network: "meta", adKey: "a1", campaignId: "now" },
            { network: "meta", adKey: "a3", campaignId: "now" },
            { network: "meta", adKey: "a2", campaignId: "old" },
          ],
        },
      }),
    )
    expect(
      report.rows.map((row) => [row.key, row.conversations, row.phones]),
    ).toEqual([
      ["meta:now", 3, 2],
      ["meta:old", 2, 0],
      ["meta:", 1, 0],
    ])
    expect(report.rows[0]?.networkData).toMatchObject({
      spend: 12,
      impressions: 2000,
      clicks: 20,
      status: null,
    })
    expect(report.rows[0]?.adKey).toBeNull()
  })

  test("Google numbers come per campaign: a campaign row has them, an ad row does not", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleCampaigns: [
          {
            campaignId: "g1",
            campaignName: "Search",
            network: "google",
            status: "active",
            providerStatus: "ENABLED",
            currency: "VND",
            spend: 100,
            impressions: 50,
            clicks: 5,
            ctr: 10,
            cpc: 20,
            cpm: 2000,
          },
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      {
        ...group({ network: "google", adKey: "ag~ad", campaignId: "g1" }),
        count: 1,
      },
    ])

    const ads = await ready()
    expect(ads.rows).toHaveLength(1)
    expect(ads.rows[0]).toMatchObject({
      key: "google:ag~ad",
      campaignName: "Search",
      networkData: null,
    })

    const campaigns = await ready({ level: "campaign" })
    expect(campaigns.rows[0]).toMatchObject({
      key: "google:g1",
      name: "Search",
      conversations: 1,
      networkData: { currency: "VND", spend: 100 },
    })
  })

  test("sorts every row globally: nulls last both ways, ties by key, revenue compared exactly", async () => {
    mocks.countOrders.mockResolvedValue([
      orderGroup({ adKey: "a", revenue: "0.000001" }),
      orderGroup({ adKey: "b", revenue: "9007199254740993.000001" }),
      orderGroup({ adKey: "c", revenue: "9007199254740993.000002" }),
      orderGroup({ adKey: "d", currency: "VND", revenue: "5" }),
    ])

    const desc = await ready({ sortBy: "revenue", sortCurrency: "USD" })
    expect(desc.rows.map((row) => row.adKey)).toEqual(["c", "b", "a", "d"])
    const asc = await ready({
      sortBy: "revenue",
      sortCurrency: "USD",
      sortDirection: "asc",
    })
    expect(asc.rows.map((row) => row.adKey)).toEqual(["a", "b", "c", "d"])
    const ties = await ready({ sortBy: "closedOrders" })
    expect(ties.rows.map((row) => row.adKey)).toEqual(["a", "b", "c", "d"])
  })

  test("pages after sorting and filters, with totals over every matching row", async () => {
    mocks.countConversations.mockResolvedValue(
      Array.from({ length: 30 }, (_, index) => ({
        ...group({ adKey: `ad${String(index).padStart(2, "0")}` }),
        count: index + 1,
      })),
    )
    mocks.countDistinctPhones.mockResolvedValue(11)

    const page = await ready({
      sortBy: "conversations",
      page: 2,
      perPage: 10,
      search: "AD1",
    })

    // ad10..ad19 match the search.
    expect(page.totalCount).toBe(10)
    expect(page.pageCount).toBe(1)
    expect(page.rows).toHaveLength(0)
    expect(page.totals.conversations).toBe(
      Array.from({ length: 10 }, (_, index) => index + 11).reduce(
        (a, b) => a + b,
        0,
      ),
    )
    expect(page.totals.phones).toBe(11)
    expect(mocks.countDistinctPhones).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "perAdClick",
        rows: expect.arrayContaining([
          { network: "meta", adKey: "ad15", campaignId: null },
        ]),
      }),
    )
  })

  test("with every row matching, the distinct total reads the whole scope; per message it is the sum of the rows", async () => {
    mocks.countPhonesByRow.mockResolvedValue([
      phoneRow({ adKey: "a1", count: 2 }),
      phoneRow({ adKey: "a2", count: 3 }),
    ])
    mocks.countDistinctPhones.mockResolvedValue(4)

    expect((await ready()).totals.phones).toBe(4)
    expect(mocks.countDistinctPhones).toHaveBeenCalledWith(
      expect.objectContaining({ rows: undefined }),
    )

    mocks.countDistinctPhones.mockClear()
    const perMessage = await ready({ phoneCountMode: "perMessage" })
    expect(perMessage.totals.phones).toBe(5)
    expect(mocks.countDistinctPhones).not.toHaveBeenCalled()
  })

  test("totals recompute the close rate and keep currencies apart", async () => {
    mocks.countOrders.mockResolvedValue([
      orderGroup({
        adKey: "a",
        newOrders: 4,
        closedOrders: 1,
        unknownOrders: 2,
        revenue: "1.5",
      }),
      orderGroup({
        adKey: "b",
        newOrders: 2,
        closedOrders: 2,
        revenue: "2.25",
      }),
      orderGroup({
        adKey: "b",
        currency: "VND",
        newOrders: 1,
        closedOrders: 1,
        revenue: "1000",
      }),
    ])

    const report = await ready()

    expect(report.totals).toMatchObject({
      newOrders: 7,
      closedOrders: 4,
      unknownOrders: 2,
      closeRate: 4 / 5,
      revenueByCurrency: [
        { currency: "USD", amount: "3.75" },
        { currency: "VND", amount: "1000" },
      ],
    })
  })

  test("before counting started our numbers are null (never 0) and nothing is read", async () => {
    mocks.getCountedSince.mockResolvedValue(undefined)
    mocks.readNetworkData.mockResolvedValue(
      network({ metaAds: [metaAd({ adId: "a1" })] }),
    )

    const report = await ready()

    expect(report.coverage.complete).toBe(false)
    expect(report.rows[0]).toMatchObject({
      conversations: null,
      phones: null,
      newOrders: null,
      revenueByCurrency: null,
      networkData: { spend: 10 },
    })
    expect(report.totals.conversations).toBeNull()
    expect(report.totals.closeRate).toBeNull()
    expect(mocks.countConversations).not.toHaveBeenCalled()
    expect(mocks.countOrders).not.toHaveBeenCalled()
  })

  test("narrowed to a channel, network-only rows are left out", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        metaAds: [metaAd({ adId: "a1" }), metaAd({ adId: "quiet" })],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1" }), count: 1 },
    ])

    expect((await ready()).totalCount).toBe(2)
    expect(
      (await ready({ channel: "zalo" })).rows.map((row) => row.key),
    ).toEqual(["meta:a1"])
  })

  test("archived or deleted Meta ads with no delivery are not listed", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        metaAds: [
          metaAd({ adId: "gone", status: "deleted", hadDelivery: false }),
          metaAd({ adId: "old", status: "archived", hadDelivery: false }),
          metaAd({ adId: "spent", status: "archived", hadDelivery: true }),
          metaAd({ adId: "paused", status: "paused", hadDelivery: false }),
        ],
      }),
    )

    const report = await ready({ sortBy: "name", sortDirection: "asc" })

    expect(report.rows.map((row) => row.adKey)).toEqual(["paused", "spent"])
  })

  test("more than 10,000 rows is tooLarge, never truncated", async () => {
    mocks.countConversations.mockResolvedValue(
      Array.from({ length: 10_001 }, (_, index) => ({
        ...group({ adKey: `ad${index}` }),
        count: 1,
      })),
    )

    const report = await getAdsAttributedAds(request)

    expect(report).toEqual({ state: "tooLarge", reason: "tooManyRows" })
    expect(mocks.countDistinctPhones).not.toHaveBeenCalled()
  })

  test("withConversationsOnly and campaignId filter rows and totals", async () => {
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1", campaignId: "c1" }), count: 2 },
    ])
    mocks.countOrders.mockResolvedValue([
      orderGroup({ adKey: "a2", campaignId: "c2" }),
    ])

    const withConversations = await ready({ withConversationsOnly: true })
    expect(withConversations.rows.map((row) => row.adKey)).toEqual(["a1"])
    expect(withConversations.totals.newOrders).toBe(0)

    const ofCampaign = await ready({ campaignId: "c2" })
    expect(ofCampaign.rows.map((row) => row.adKey)).toEqual(["a2"])
    expect(ofCampaign.totals.conversations).toBe(0)
  })

  test("a money sort needs sortCurrency, and inbox ids must be the workspace's", async () => {
    await expect(
      getAdsAttributedAds({ ...request, sortBy: "spend" }),
    ).rejects.toThrow()

    mocks.listInboxes.mockResolvedValue([{ id: "5" }])
    await expect(
      getAdsAttributedAds({ ...request, inboxIds: ["5", "6"] }),
    ).rejects.toMatchObject({ key: "invalidInboxIds" })
  })

  test("an unknown ad is one row per network and campaign; the campaign filter equals the campaign row", async () => {
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: null, campaignId: "c1" }), count: 2 },
      { ...group({ adKey: null, campaignId: "c2" }), count: 3 },
    ])

    const ads = await ready({ sortBy: "conversations", sortDirection: "asc" })
    expect(
      ads.rows.map((row) => [
        row.key,
        row.adKey,
        row.campaignId,
        row.conversations,
      ]),
    ).toEqual([
      ["meta::c1", null, "c1", 2],
      ["meta::c2", null, "c2", 3],
    ])

    const ofC1 = await ready({ campaignId: "c1" })
    const campaigns = await ready({ level: "campaign" })
    const c1Row = campaigns.rows.find((row) => row.campaignId === "c1")
    expect(ofC1.totals.conversations).toBe(2)
    expect(c1Row?.conversations).toBe(ofC1.totals.conversations)
  })

  test("an ad with only phones or only orders gets its campaign; an unlisted ad stays in one campaign", async () => {
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "moved", campaignId: "c2" }), count: 3 },
    ])
    mocks.countOrders.mockResolvedValue([
      orderGroup({ adKey: "ordersOnly", campaignId: "c8" }),
      orderGroup({ adKey: "moved", campaignId: "c1" }),
    ])
    mocks.countPhonesByRow.mockResolvedValue([
      phoneRow({ adKey: "phonesOnly", count: 1, storedCampaignId: "c9" }),
    ])

    const ads = await ready({ sortBy: "name" })
    expect(
      Object.fromEntries(ads.rows.map((row) => [row.adKey, row.campaignId])),
    ).toEqual({ moved: "c1", ordersOnly: "c8", phonesOnly: "c9" })

    const ofC1 = await ready({ campaignId: "c1" })
    expect(ofC1.totals).toMatchObject({ conversations: 3, newOrders: 1 })
    const campaigns = await ready({ level: "campaign" })
    expect(campaigns.rows.find((row) => row.campaignId === "c1")).toMatchObject(
      { conversations: 3, newOrders: 1 },
    )
    expect(campaigns.rows.some((row) => row.campaignId === "c2")).toBe(false)
  })

  test("clicks, CTR and CPC have a total only for one network; spend, impressions and CPM always", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        metaAds: [metaAd({ adId: "a1" })],
        googleCampaigns: [
          {
            campaignId: "g1",
            campaignName: "Search",
            network: "google",
            status: "active",
            providerStatus: "ENABLED",
            currency: "USD",
            spend: 30,
            impressions: 1000,
            clicks: 50,
            ctr: 5,
            cpc: 0.6,
            cpm: 30,
          },
        ],
      }),
    )

    const all = await ready({ level: "campaign" })
    expect(all.totals.networkByCurrency).toEqual([
      {
        currency: "USD",
        spend: 40,
        impressions: 2000,
        clicks: null,
        ctr: null,
        cpc: null,
        cpm: 20,
      },
    ])

    mocks.readNetworkData.mockResolvedValue(
      network({ metaAds: [metaAd({ adId: "a1" })] }),
    )
    const meta = await ready({ level: "campaign", network: "meta" })
    expect(meta.totals.networkByCurrency[0]).toMatchObject({
      clicks: 10,
      ctr: 1,
      cpc: 1,
    })
  })

  test("network coverage is passed through, and a network that failed leaves our numbers", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        coverage: [
          {
            network: "meta",
            state: "unavailable",
            reason: "appThrottled",
            dataLevel: null,
            timezone: null,
            dataAsOf: null,
            isStale: false,
          },
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1" }), count: 3 },
    ])

    const report = await ready({ network: "meta" })

    expect(report.networkCoverage[0]).toMatchObject({
      state: "unavailable",
      reason: "appThrottled",
    })
    expect(report.rows[0]?.conversations).toBe(3)
    expect(mocks.readNetworkData).toHaveBeenCalledWith(
      expect.objectContaining({ network: "meta" }),
    )
  })
})

import { beforeEach, describe, expect, test, vi } from "vitest"
import type { NetworkMetrics } from "../src/ads-analytics/ad-performance-report-schema"
import type { GoogleNetworkRow } from "../src/ads-analytics/google-network-adapter"
import type { AdsNetworkRow } from "../src/ads-analytics/network-adapter"
import type { ReportingSources } from "../src/ads-analytics/reporting-sources"
import type { TiktokNetworkRow } from "../src/ads-analytics/tiktok-network-rows"
import type { NetworkData } from "../src/ads-attribution/attributed-ads-network"

const mocks = vi.hoisted(() => ({
  countConversations: vi.fn(),
  countOrders: vi.fn(),
  countPhonesByRow: vi.fn(),
  countDistinctPhones: vi.fn(),
  getCountedSince: vi.fn(),
  findSettings: vi.fn(),
  listTimezones: vi.fn(),
  listInboxes: vi.fn(),
  readNetworkData: vi.fn(),
  upsertOwnership: vi.fn(),
  markerExists: vi.fn(),
  markerPut: vi.fn(),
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
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  distributedStore: {
    exists: mocks.markerExists,
    put: mocks.markerPut,
  },
}))
vi.mock(
  "@chatbotx.io/database/repositories/ads-ad-ownership",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/database/repositories/ads-ad-ownership")
    >()),
    adsAdOwnershipRepository: { upsertMany: mocks.upsertOwnership },
  }),
)
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: mocks.findSettings },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  workspaceRepository: { listTimezones: mocks.listTimezones },
  inboxRepository: { listIdentitiesByIds: mocks.listInboxes },
}))
vi.mock(
  "../src/ads-attribution/attributed-ads-network",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../src/ads-attribution/attributed-ads-network")
    >()),
    readNetworkData: mocks.readNetworkData,
  }),
)

const {
  buildAdsAttributedAds,
  buildAdsAttributedAdsWithSources,
  getAdsAttributedAds,
} = await import("../src/ads-attribution/attributed-ads")

const metrics = (overrides: Partial<NetworkMetrics> = {}): NetworkMetrics => ({
  spend: 10,
  impressions: 1000,
  reach: null,
  frequency: null,
  clicks: 10,
  ctr: 1,
  cpc: 1,
  cpm: 10,
  linkClicks: null,
  linkCtr: null,
  linkCpc: null,
  messagingConversationsStarted: null,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  purchaseRoas: null,
  comments: null,
  ...overrides,
})

/** A Meta row of any level (an ad by default), as the adapter returns it. */
const metaRow = (
  overrides: Partial<Omit<AdsNetworkRow, "metrics">> & {
    id: string
    metrics?: Partial<NetworkMetrics>
  },
): AdsNetworkRow => ({
  network: "meta",
  level: "ad",
  name: `Ad ${overrides.id}`,
  campaignId: "mc1",
  campaignName: "Meta campaign",
  adSetId: null,
  adSetName: null,
  adAccountId: "act_1",
  currency: "USD",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  status: "active",
  issues: [],
  reviewFeedback: [],
  budget: null,
  schedule: null,
  hadDelivery: true,
  ...overrides,
  metrics: metrics(overrides.metrics),
})
const metaAd = (
  overrides: Partial<Omit<AdsNetworkRow, "metrics">> & {
    adId: string
    metrics?: Partial<NetworkMetrics>
  },
): AdsNetworkRow => {
  const { adId, ...rest } = overrides
  return metaRow({ ...rest, id: adId })
}

/** A Google row of any level (a campaign by default), as `readGoogleNetworkLevel` returns it. */
const googleRow = (
  overrides: Partial<Omit<AdsNetworkRow, "metrics">> & {
    id: string
    metrics?: Partial<NetworkMetrics>
    google?: Partial<GoogleNetworkRow["google"]>
  },
): GoogleNetworkRow => {
  const { google, ...rest } = overrides
  return {
    ...metaRow({
      level: "campaign",
      name: `Campaign ${overrides.id}`,
      campaignId: overrides.id,
      campaignName: `Campaign ${overrides.id}`,
      adAccountId: "1234567890",
      configuredStatus: "ENABLED",
      effectiveStatus: null,
      ...rest,
      network: "google",
    }),
    google: {
      conversions: null,
      conversionsValue: null,
      allConversions: null,
      performanceMax: false,
      sharedBudget: null,
      adId: null,
      adType: null,
      nameFromType: false,
      ...google,
    },
  }
}

/** `ads` are the ad snapshot's ads; `metaRows` the rows of the level (the ads themselves by default). */
const network = (
  overrides: Partial<NetworkData> & { ads?: AdsNetworkRow[] } = {},
): NetworkData => {
  const { ads = [], ...rest } = overrides
  return {
    metaAds: ads.map((row) => ({
      adId: row.id,
      adAccountId: row.adAccountId,
      campaignId: row.campaignId,
      campaignName: row.campaignName,
      adSetId: row.adSetId,
      adSetName: row.adSetName,
      pageId: null,
      creativeId: null,
      creativeName: null,
      status: row.status,
      hadDelivery: row.hadDelivery,
      currency: row.currency,
      metrics: row.metrics,
    })),
    metaRows: ads,
    googleRows: [],
    googleAds: [],
    tiktokRows: [],
    tiktokAds: [],
    tiktokAdRefs: [],
    trackingLinkRows: [],
    coverage: [],
    ...rest,
  }
}

const group = (
  overrides: Partial<{
    network: "meta" | "google" | "tiktok" | "zalo" | "line" | "telegram" | null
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
    adSetId?: string | null
    storedCampaignId?: string | null
  },
) => ({
  storedCampaignId: null,
  adSetId: null,
  ...group(overrides),
  ...overrides,
})

const request = {
  workspaceId: "1",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-03T00:00:00Z",
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listTimezones.mockResolvedValue([{ id: "1", timezone: "UTC" }])
  mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
  mocks.findSettings.mockResolvedValue(null)
  mocks.countConversations.mockResolvedValue([])
  mocks.countOrders.mockResolvedValue([])
  mocks.countPhonesByRow.mockResolvedValue([])
  mocks.countDistinctPhones.mockResolvedValue(0)
  mocks.readNetworkData.mockResolvedValue(network())
  mocks.upsertOwnership.mockResolvedValue(undefined)
  mocks.markerExists.mockResolvedValue(false)
  mocks.markerPut.mockResolvedValue(undefined)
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
      network({ ads: [metaAd({ adId: "a1" })] }),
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
        ads: [
          metaAd({ adId: "a1", campaignId: "now", metrics: { spend: 5 } }),
          metaAd({ adId: "a3", campaignId: "now", metrics: { spend: 7 } }),
        ],
        metaRows: [
          metaRow({
            id: "now",
            level: "campaign",
            name: "Now",
            metrics: { spend: 12, impressions: 2000, clicks: 20 },
          }),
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
          parentsOfAd: [
            { network: "meta", adKey: "a1", campaignId: "now", adSetId: null },
            { network: "meta", adKey: "a3", campaignId: "now", adSetId: null },
            { network: "meta", adKey: "a2", campaignId: "old", adSetId: null },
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
      status: "active",
    })
    expect(report.rows[0]?.adKey).toBeNull()
  })

  test("Google ads: its own numbers, conversions and parents; an unnamed ad gives its type and id", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({
            id: "ag~ad",
            level: "ad",
            name: "RESPONSIVE_SEARCH_AD ad",
            campaignId: "g1",
            campaignName: "Search",
            adSetId: "ag",
            adSetName: "Shoes",
            currency: "VND",
            metrics: { spend: 100, reach: null },
            google: {
              conversions: 2.5,
              conversionsValue: 300,
              allConversions: 4,
              adId: "ad",
              adType: "RESPONSIVE_SEARCH_AD",
              nameFromType: true,
            },
          }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      {
        ...group({ network: "google", adKey: "ag~ad", campaignId: "old" }),
        count: 1,
      },
    ])

    const ads = await ready()

    expect(ads.rows).toHaveLength(1)
    expect(ads.rows[0]).toMatchObject({
      key: "google:ag~ad",
      name: "RESPONSIVE_SEARCH_AD ad",
      unnamedAd: { type: "RESPONSIVE_SEARCH_AD", id: "ad" },
      // Google's current campaign wins over the one the click stored.
      campaignId: "g1",
      campaignName: "Search",
      adSetId: "ag",
      adSetName: "Shoes",
      adAccountId: "1234567890",
      conversations: 1,
      networkData: {
        currency: "VND",
        spend: 100,
        conversions: 2.5,
        conversionsValue: 300,
        allConversions: 4,
        configuredStatus: "ENABLED",
      },
    })
  })

  test("Google campaigns: a Performance Max campaign has its row and spend; a shared budget says by how many", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({
            id: "pmax",
            metrics: { spend: 70, reach: 900 },
            budget: {
              ownerLevel: "campaign",
              ownerId: "pmax",
              period: "daily",
              amount: 20,
              remaining: null,
              currency: "USD",
            },
            google: {
              performanceMax: true,
              sharedBudget: { campaignCount: 3 },
            },
          }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      {
        ...group({ network: "google", adKey: null, campaignId: "pmax" }),
        count: 2,
      },
    ])

    const report = await ready({ level: "campaign" })

    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({
      key: "google:pmax",
      name: "Campaign pmax",
      conversations: 2,
      unnamedAd: null,
      networkData: {
        spend: 70,
        reach: 900,
        budget: { period: "daily", amount: 20, sharedCampaignCount: 3 },
      },
    })
  })

  test("Google ad groups are ad set rows: an ad's group is the one of its key, its campaign Google's", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({
            id: "ag",
            level: "adSet",
            name: "Shoes",
            campaignId: "g1",
            adSetId: "ag",
            adSetName: "Shoes",
            metrics: { spend: 9 },
          }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      {
        ...group({ network: "google", adKey: "ag~1", campaignId: "old" }),
        count: 2,
      },
      {
        ...group({ network: "google", adKey: "other~2", campaignId: "g2" }),
        count: 1,
      },
    ])

    const report = await ready({ level: "adSet" })

    expect(
      report.rows.map((row) => [
        row.key,
        row.campaignId,
        row.conversations,
        row.networkData?.spend ?? null,
      ]),
    ).toEqual([
      ["google:ag", "g1", 2, 9],
      // An ad group Google did not return keeps the campaign its click stored.
      ["google:other", "g2", 1, null],
    ])
    expect(mocks.countPhonesByRow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grouping: {
          level: "adSet",
          parentsOfAd: [
            {
              network: "google",
              adKey: "ag~1",
              campaignId: "g1",
              adSetId: "ag",
            },
            {
              network: "google",
              adKey: "other~2",
              campaignId: "g2",
              adSetId: "other",
            },
          ],
        },
      }),
    )
  })

  test("narrowed, a Google campaign row is the sum of its matching ads (reach null, conversions summed); an ad row keeps the whole ad's", async () => {
    mocks.countConversations.mockResolvedValue([
      {
        ...group({ network: "google", adKey: "ag~ad1", campaignId: "g1" }),
        count: 1,
      },
      {
        ...group({ network: "google", adKey: "ag~ad2", campaignId: "g1" }),
        count: 1,
      },
    ])
    const googleAd = (id: string, spend: number, conversions: number) =>
      googleRow({
        id,
        level: "ad",
        adSetId: "ag",
        campaignId: "g1",
        metrics: { spend, impressions: spend * 100, clicks: spend, reach: 7 },
        google: { conversions },
      })
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({
            id: "g1",
            metrics: { spend: 100, impressions: 10_000, reach: 900 },
            google: { conversions: 40 },
          }),
        ],
        googleAds: [
          googleAd("ag~ad1", 3, 1),
          googleAd("ag~ad2", 4, 2),
          // No facts in the scope: its spend is never part of the sum.
          googleAd("ag~ad3", 50, 9),
        ],
      }),
    )
    const campaigns = await ready({ level: "campaign", channel: "zalo" })
    expect(campaigns.rows[0]).toMatchObject({
      key: "google:g1",
      networkData: {
        spend: 7,
        impressions: 700,
        reach: null,
        frequency: null,
        conversions: 3,
        configuredStatus: "ENABLED",
      },
    })

    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({
            id: "ag~ad1",
            level: "ad",
            adSetId: "ag",
            campaignId: "g1",
          }),
        ],
      }),
    )
    const ads = await ready({ channel: "zalo" })
    expect(ads.rows[0]?.networkData?.spend).toBe(10)
  })

  test("sorts by Google's conversions over every row, rows without them last", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        googleRows: [
          googleRow({ id: "g1", google: { conversions: 1 } }),
          googleRow({ id: "g2", google: { conversions: 5 } }),
        ],
        metaRows: [metaRow({ id: "m1", level: "campaign" })],
      }),
    )

    const report = await ready({ level: "campaign", sortBy: "conversions" })

    expect(report.rows.map((row) => row.key)).toEqual([
      "google:g2",
      "google:g1",
      "meta:m1",
    ])
    await expect(
      getAdsAttributedAds({
        ...request,
        level: "campaign",
        sortBy: "conversionsValue",
      }),
    ).rejects.toThrow()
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
          { network: "meta", adKey: "ad15", adSetId: null, campaignId: null },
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
      network({ ads: [metaAd({ adId: "a1" })] }),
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
        ads: [metaAd({ adId: "a1" }), metaAd({ adId: "quiet" })],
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
        ads: [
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

  test("with an ad account, the network read is asked for that account only and the 10,000-row cap counts the rows of that account", async () => {
    // 10,001 ads with facts, none of them in the asked account (no Meta row names their account).
    mocks.countConversations.mockResolvedValue(
      Array.from({ length: 10_001 }, (_, index) => ({
        ...group({ adKey: `other${index}` }),
        count: 1,
      })),
    )
    mocks.readNetworkData.mockResolvedValue(
      network({ ads: [metaAd({ adId: "mine", adAccountId: "act_2" })] }),
    )

    const report = await ready({ adAccountId: "act_2" })

    expect(mocks.readNetworkData).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_2" }),
    )
    expect(report.rows.map((row) => row.adKey)).toEqual(["mine"])
  })

  test("without an ad account the network read is not given one, and the cap still applies to every row", async () => {
    mocks.countConversations.mockResolvedValue(
      Array.from({ length: 10_001 }, (_, index) => ({
        ...group({ adKey: `other${index}` }),
        count: 1,
      })),
    )

    const report = await getAdsAttributedAds(request)

    expect(mocks.readNetworkData.mock.calls[0]?.[0]).not.toHaveProperty(
      "adAccountId",
    )
    expect(report).toEqual({ state: "tooLarge", reason: "tooManyRows" })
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

  test("adAccountId keeps the rows Meta lists in that account, our numbers and totals with them", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAd({ adId: "a1", adAccountId: "act_1", metrics: { spend: 5 } }),
          metaAd({ adId: "a2", adAccountId: "act_2", metrics: { spend: 7 } }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1" }), count: 2 },
      { ...group({ adKey: "a2" }), count: 3 },
      { ...group({ adKey: "unlisted", campaignId: "c9" }), count: 4 },
      {
        ...group({ network: "google", adKey: "g~1", campaignId: "g1" }),
        count: 1,
      },
    ])

    const ofAccount = await ready({ adAccountId: "act_2" })

    expect(ofAccount.rows.map((row) => row.adKey)).toEqual(["a2"])
    expect(ofAccount.totals.conversations).toBe(3)
    expect(
      ofAccount.totals.networkByCurrency.map((entry) => entry.spend),
    ).toEqual([7])
    await expect(
      getAdsAttributedAds({ ...request, adAccountId: "123" }),
    ).rejects.toThrow()
  })

  describe("the workspace's ad account selection", () => {
    const selected = (meta: string[] | null = ["act_1"]) =>
      mocks.findSettings.mockResolvedValue({
        phoneCountMode: "perMessage",
        metaAdAccountIds: meta,
        tiktokAdvertiserIds: null,
      })
    const facts = () =>
      mocks.countConversations.mockResolvedValue([
        { ...group({ adKey: "a1" }), count: 2 },
        { ...group({ adKey: "gone", campaignId: "c9" }), count: 5 },
      ])

    test.each([
      ["connected", { network: "meta", state: "connected" }],
      [
        "partial",
        {
          network: "meta",
          state: "partial",
          reason: "providerUnavailable",
          excludedAccountCount: 1,
        },
      ],
      [
        "unavailable",
        {
          network: "meta",
          state: "unavailable",
          reason: "providerUnavailable",
        },
      ],
    ])("meta read %s: the coverage says when the selection leaves numbers incomplete", async (_name, coverage) => {
      selected()
      facts()
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads:
            coverage.state === "unavailable"
              ? []
              : [metaAd({ adId: "a1", adAccountId: "act_1" })],
          coverage: [coverage as never],
        }),
      )

      const report = await ready()

      expect(report.networkCoverage).toEqual([
        coverage.state === "connected"
          ? coverage
          : { ...coverage, accountSelectionNarrows: true },
      ])
    })

    test("an archived campaign absent from the inventory is in the account of its ads", async () => {
      selected()
      mocks.countConversations.mockResolvedValue([
        { ...group({ adKey: "a1" }), count: 2 },
      ])
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [
            metaAd({
              adId: "a1",
              adAccountId: "act_1",
              campaignId: "old",
              adSetId: "s1",
            }),
          ],
          metaRows: [],
          coverage: [{ network: "meta", state: "connected" } as never],
        }),
      )

      const campaigns = await ready({ level: "campaign" })
      const adSets = await ready({ level: "adSet" })

      expect(campaigns.rows.map((row) => row.campaignId)).toEqual(["old"])
      expect(campaigns.rows[0]?.adAccountId).toBe("act_1")
      expect(adSets.rows.map((row) => row.adSetId)).toEqual(["s1"])
    })

    test("every fact read carries the same selection, at every level and for the distinct total", async () => {
      selected(["act_1", "act_2"])
      mocks.countConversations.mockResolvedValue([
        { ...group({ adKey: "a1" }), count: 2 },
      ])
      mocks.countPhonesByRow.mockResolvedValue([
        phoneRow({ adKey: "a1", count: 2 }),
      ])
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [metaAd({ adId: "a1", adAccountId: "act_1" })],
          coverage: [{ network: "meta", state: "connected" } as never],
        }),
      )

      for (const level of ["ad", "adSet", "campaign"] as const) {
        vi.clearAllMocks()
        await ready({ level, phoneCountMode: "perContact" })

        const scopes = [
          mocks.countConversations.mock.calls[0]?.[0],
          mocks.countOrders.mock.calls[0]?.[0],
          ...mocks.countPhonesByRow.mock.calls.map(([input]) => input.scope),
          ...mocks.countDistinctPhones.mock.calls.map(([input]) => input.scope),
        ]
        expect(scopes.length).toBeGreaterThanOrEqual(4)
        for (const scope of scopes) {
          expect(scope.adAccountSelections).toEqual([
            { network: "meta", adAccountIds: ["act_1", "act_2"] },
          ])
          expect(scope).not.toHaveProperty("excludedFacts")
        }
      }
    })

    test("both networks narrowed are two selections; a network left at all has none", async () => {
      mocks.findSettings.mockResolvedValue({
        phoneCountMode: "perMessage",
        metaAdAccountIds: null,
        tiktokAdvertiserIds: ["700"],
      })

      await ready()

      expect(
        mocks.countConversations.mock.calls[0]?.[0].adAccountSelections,
      ).toEqual([{ network: "tiktok", adAccountIds: ["700"] }])
    })

    test("with no selection the scope is the same as before: no predicate, every fact counts", async () => {
      mocks.findSettings.mockResolvedValue(null)
      mocks.countConversations.mockResolvedValue([
        { ...group({ adKey: "ghost" }), count: 5 },
        { ...group({ adKey: null, campaignId: null }), count: 2 },
      ])
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [],
          coverage: [{ network: "meta", state: "connected" } as never],
        }),
      )

      const report = await ready({ level: "campaign" })

      expect(report.totals.conversations).toBe(7)
      for (const [input] of mocks.countPhonesByRow.mock.calls) {
        expect(input.scope).not.toHaveProperty("adAccountSelections")
      }
      expect(mocks.countConversations.mock.calls[0]?.[0]).not.toHaveProperty(
        "adAccountSelections",
      )
    })

    const connected = (dataAsOf = "2026-12-01T10:00:00.000Z") =>
      [{ network: "meta", state: "connected", dataAsOf }] as never

    const inventory = (dataAsOf?: string) =>
      network({
        ads: [metaAd({ adId: "a1", adAccountId: "act_1", campaignId: "mc1" })],
        coverage: connected(dataAsOf),
      })

    test("a fresh read with a selection records its ads as ownership before the facts are read", async () => {
      selected()
      const order: string[] = []
      mocks.upsertOwnership.mockImplementation(() => {
        order.push("ownership")
        return Promise.resolve()
      })
      mocks.countConversations.mockImplementation(() => {
        order.push("facts")
        return Promise.resolve([])
      })
      mocks.readNetworkData.mockResolvedValue(inventory())

      await ready()

      expect(order).toEqual(["ownership", "facts"])
      expect(mocks.upsertOwnership).toHaveBeenCalledWith({
        workspaceId: "1",
        ads: [
          {
            network: "meta",
            adKey: "a1",
            adAccountId: "act_1",
            campaignId: "mc1",
          },
        ],
      })
    })

    test("TikTok ads are recorded with every creative id that names them", async () => {
      mocks.findSettings.mockResolvedValue({
        phoneCountMode: "perMessage",
        metaAdAccountIds: null,
        tiktokAdvertiserIds: ["700"],
      })
      mocks.readNetworkData.mockResolvedValue(
        network({
          tiktokAdRefs: [
            {
              id: "v2-1",
              clickedIds: ["v2-1", "c1"],
              campaignId: "tc1",
              adSetId: "tg1",
              adAccountId: "700",
            },
          ],
          coverage: [
            {
              network: "tiktok",
              state: "connected",
              dataAsOf: "2026-12-01T10:00:00.000Z",
            } as never,
          ],
        }),
      )

      await ready()

      expect(mocks.upsertOwnership.mock.calls[0]?.[0].ads).toEqual([
        {
          network: "tiktok",
          adKey: "c1",
          adAccountId: "700",
          campaignId: "tc1",
        },
        {
          network: "tiktok",
          adKey: "v2-1",
          adAccountId: "700",
          campaignId: "tc1",
        },
      ])
    })

    test("no selection: nothing is recorded and Redis is not asked", async () => {
      mocks.findSettings.mockResolvedValue(null)
      mocks.readNetworkData.mockResolvedValue(inventory())

      await ready()

      expect(mocks.upsertOwnership).not.toHaveBeenCalled()
      expect(mocks.markerExists).not.toHaveBeenCalled()
    })

    /** A Meta inventory of `count` ads in act_1, each with its own id. */
    const manyAds = (count: number, dataAsOf = "2026-12-01T10:00:00.000Z") =>
      network({
        ads: Array.from({ length: count }, (_, index) =>
          metaAd({
            adId: `a${String(index).padStart(6, "0")}`,
            adAccountId: "act_1",
            campaignId: "mc1",
          }),
        ),
        coverage: connected(dataAsOf),
      })

    const pending = () => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      return { gate, release }
    }

    test("a recorded ownership list (marker present) writes nothing; a changed selection or list records again", async () => {
      selected()
      mocks.readNetworkData.mockResolvedValue(inventory())
      mocks.markerExists.mockResolvedValue(true)

      await ready()

      expect(mocks.upsertOwnership).not.toHaveBeenCalled()
      expect(mocks.markerPut).not.toHaveBeenCalled()

      mocks.markerExists.mockResolvedValue(false)
      await ready()
      selected(["act_1", "act_9"])
      await ready()
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [
            metaAd({ adId: "a1", adAccountId: "act_1", campaignId: "mc1" }),
            metaAd({ adId: "a2", adAccountId: "act_1", campaignId: "mc1" }),
          ],
          coverage: connected(),
        }),
      )
      await ready()

      const keys = mocks.markerExists.mock.calls.map(([key]) => key)
      expect(new Set(keys).size).toBe(3)
      expect(mocks.upsertOwnership).toHaveBeenCalledTimes(3)
    })

    test("the marker is put only after the upsert resolved, under the key that was checked", async () => {
      selected()
      const write = pending()
      const order: string[] = []
      mocks.upsertOwnership.mockImplementation(async () => {
        order.push("upsert start")
        await write.gate
        order.push("upsert done")
      })
      mocks.markerPut.mockImplementation(() => {
        order.push("put")
        return Promise.resolve()
      })
      mocks.readNetworkData.mockResolvedValue(inventory())

      const report = ready()
      await vi.waitFor(() => expect(order).toEqual(["upsert start"]))
      expect(mocks.markerPut).not.toHaveBeenCalled()
      write.release()
      await report

      expect(order).toEqual(["upsert start", "upsert done", "put"])
      expect(mocks.markerPut).toHaveBeenCalledWith(
        mocks.markerExists.mock.calls[0]?.[0],
        "1",
        3600,
      )
    })

    test("a report whose upsert is still running does not read facts until it resolves", async () => {
      selected()
      const write = pending()
      mocks.upsertOwnership.mockImplementation(() => write.gate)
      mocks.readNetworkData.mockResolvedValue(manyAds(2500))

      const report = ready()
      await vi.waitFor(() => expect(mocks.upsertOwnership).toHaveBeenCalled())
      expect(mocks.countConversations).not.toHaveBeenCalled()
      write.release()
      await report

      expect(mocks.countConversations).toHaveBeenCalledTimes(1)
    })

    test("ten concurrent reports (page and export at once) each read facts only after an upsert", async () => {
      selected()
      // An alias-expanded TikTok inventory: 11,000 ownership keys, more than ten batches.
      mocks.findSettings.mockResolvedValue({
        phoneCountMode: "perMessage",
        metaAdAccountIds: null,
        tiktokAdvertiserIds: ["700"],
      })
      mocks.readNetworkData.mockResolvedValue(
        network({
          tiktokAdRefs: Array.from({ length: 5500 }, (_, index) => ({
            id: `v2-${index}`,
            clickedIds: [`v2-${index}`, `c-${index}`],
            campaignId: "tc1",
            adSetId: "tg1",
            adAccountId: "700",
          })),
          coverage: [
            {
              network: "tiktok",
              state: "connected",
              dataAsOf: "2026-12-01T10:00:00.000Z",
            } as never,
          ],
        }),
      )
      const gates: (() => void)[] = []
      mocks.upsertOwnership.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            gates.push(resolve)
          }),
      )

      const callers = Promise.all([
        ...Array.from({ length: 9 }, () => ready()),
        buildAdsAttributedAds({ ...request }),
      ])
      await vi.waitFor(() => expect(gates).toHaveLength(10))
      expect(mocks.countConversations).not.toHaveBeenCalled()

      // Each caller reads facts only once its own upsert resolved: one release, one more fact read.
      for (const [released, release] of gates.entries()) {
        release()
        await vi.waitFor(() =>
          expect(mocks.countConversations).toHaveBeenCalledTimes(released + 1),
        )
      }
      await callers

      expect(mocks.upsertOwnership.mock.calls[0]?.[0].ads).toHaveLength(11_000)
      expect(mocks.countConversations).toHaveBeenCalledTimes(10)
    })

    test("a failed ownership write fails the report before any fact read and leaves no marker; the next call retries", async () => {
      selected()
      mocks.upsertOwnership.mockRejectedValueOnce(new Error("db down"))
      mocks.readNetworkData.mockResolvedValue(manyAds(2500))

      await expect(ready()).rejects.toThrow("db down")
      expect(mocks.countConversations).not.toHaveBeenCalled()
      expect(mocks.countOrders).not.toHaveBeenCalled()
      expect(mocks.countPhonesByRow).not.toHaveBeenCalled()
      expect(mocks.markerPut).not.toHaveBeenCalled()

      await expect(ready()).resolves.toMatchObject({ state: "ready" })
      expect(mocks.upsertOwnership).toHaveBeenCalledTimes(2)
      expect(mocks.markerPut).toHaveBeenCalledTimes(1)
    })

    test("the real upsert over several batches: a later batch failing leaves no marker and no fact read; the retry writes every row before the marker and the fact reads", async () => {
      selected()
      const { adsAdOwnershipRepository: real } = await vi.importActual<
        typeof import("@chatbotx.io/database/repositories/ads-ad-ownership")
      >("@chatbotx.io/database/repositories/ads-ad-ownership")
      const events: string[] = []
      let statements = 0
      let failStatement: number | null = 2
      const written = new Set<string>()
      const statement = (rows: { adKey: string }[]) => {
        statements += 1
        if (statements === failStatement) {
          return Promise.reject(new Error("batch failed"))
        }
        for (const row of rows) {
          written.add(row.adKey)
        }
        events.push(`batch ${statements}`)
        return Promise.resolve()
      }
      const stubTx = {
        insert: () => ({
          values: (rows: { adKey: string }[]) => ({
            onConflictDoUpdate: () => statement(rows),
          }),
        }),
      } as never
      mocks.upsertOwnership.mockImplementation((input) =>
        real.upsertMany(input, stubTx),
      )
      mocks.markerPut.mockImplementation(() => {
        events.push("marker")
        return Promise.resolve()
      })
      mocks.countConversations.mockImplementation(() => {
        events.push("facts")
        return Promise.resolve([])
      })
      mocks.readNetworkData.mockResolvedValue(manyAds(2500))

      await expect(ready()).rejects.toThrow("batch failed")
      expect(written.size).toBe(1000)
      expect(events).toEqual(["batch 1"])

      statements = 0
      failStatement = null
      await ready()

      expect(written.size).toBe(2500)
      expect(events.slice(1)).toEqual([
        "batch 1",
        "batch 2",
        "batch 3",
        "marker",
        "facts",
      ])
    })

    test("a marker of the earlier claim version does not stand in for a finished write", async () => {
      selected()
      mocks.readNetworkData.mockResolvedValue(inventory())
      // Only the old namespace holds a key: the new writer checks its own namespace.
      mocks.markerExists.mockImplementation((key: string) =>
        Promise.resolve(!key.startsWith("ads:ad-ownership:done:v2:")),
      )

      await ready()

      expect(mocks.upsertOwnership).toHaveBeenCalledTimes(1)
    })

    test("an unchanged dataAsOf with a changed inventory records under a new key; the same ads with new metrics do not", async () => {
      selected()
      const sameSnapshot = "2026-12-01T10:00:00.000Z"
      mocks.readNetworkData.mockResolvedValue(inventory(sameSnapshot))
      await ready()
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [
            metaAd({ adId: "a1", adAccountId: "act_1", campaignId: "mc1" }),
            metaAd({ adId: "a2", adAccountId: "act_1", campaignId: "mc1" }),
          ],
          coverage: connected(sameSnapshot),
        }),
      )
      await ready()
      const [first, second] = mocks.markerExists.mock.calls.map(([key]) => key)
      expect(first).not.toBe(second)

      mocks.readNetworkData.mockResolvedValue(
        inventory("2026-12-01T10:15:00.000Z"),
      )
      await ready()
      const [, , third] = mocks.markerExists.mock.calls.map(([key]) => key)
      expect(third).toBe(first)
    })

    test("a Redis failure on the marker read still records; on the marker write it is logged and the report continues", async () => {
      selected()
      mocks.readNetworkData.mockResolvedValue(inventory())
      mocks.markerExists.mockRejectedValue(new Error("redis down"))

      await expect(ready()).resolves.toMatchObject({ state: "ready" })
      expect(mocks.upsertOwnership).toHaveBeenCalledTimes(1)

      mocks.markerExists.mockResolvedValue(false)
      mocks.markerPut.mockRejectedValue(new Error("redis down"))
      await expect(ready()).resolves.toMatchObject({ state: "ready" })
      expect(mocks.upsertOwnership).toHaveBeenCalledTimes(2)
      expect(mocks.countConversations).toHaveBeenCalledTimes(2)
    })

    test("a campaign whose ads are in no chosen account (the read lists only chosen ones) stays out", async () => {
      selected()
      mocks.countConversations.mockResolvedValue([
        { ...group({ adKey: "b1", campaignId: "old2" }), count: 4 },
      ])
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [],
          metaRows: [],
          coverage: [{ network: "meta", state: "connected" } as never],
        }),
      )

      const report = await ready({ level: "campaign" })

      expect(report.rows).toEqual([])
    })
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
    const metaCampaign = metaRow({ id: "mc1", level: "campaign" })
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [metaAd({ adId: "a1" })],
        metaRows: [metaCampaign],
        googleRows: [
          googleRow({
            id: "g1",
            metrics: { spend: 30, impressions: 1000, clicks: 50 },
            google: { conversions: 3 },
          }),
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
        linkClicks: null,
        linkCtr: null,
        linkCpc: null,
        messagingConversationsStarted: null,
        newMessagingConversations: null,
        leads: null,
        purchases: null,
        purchaseValue: null,
        purchaseRoas: null,
        comments: null,
        conversions: null,
        conversionsValue: null,
        allConversions: null,
        tiktokDirectMessageConversations: null,
        tiktokMessagingAppConversations: null,
      },
    ])

    mocks.readNetworkData.mockResolvedValue(
      network({ ads: [metaAd({ adId: "a1" })], metaRows: [metaCampaign] }),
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

describe("getAdsAttributedAds levels", () => {
  const campaignOf = (
    id: string,
    overrides: Parameters<typeof metaRow>[0] extends infer T
      ? Partial<T>
      : never = {},
  ) =>
    metaRow({
      level: "campaign",
      name: `Campaign ${id}`,
      campaignName: `Campaign ${id}`,
      ...overrides,
      id,
      campaignId: id,
    })

  test("a campaign's reach is Meta's own at that level, never the sum of its ads", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAd({ adId: "a1", metrics: { reach: 100 } }),
          metaAd({ adId: "a2", metrics: { reach: 100 } }),
        ],
        metaRows: [
          campaignOf("mc1", {
            metrics: {
              spend: 20,
              impressions: 2000,
              reach: 150,
              frequency: 1.3,
            },
          }),
        ],
      }),
    )

    const report = await ready({ level: "campaign" })

    expect(report.rows[0]?.networkData).toMatchObject({
      spend: 20,
      reach: 150,
      frequency: 1.3,
    })
    expect(report.networkCapabilities).toEqual([])
  })

  test("narrowed, a campaign sums only its ads with facts there: a sibling's spend is left out, reach is null", async () => {
    const budget = {
      ownerLevel: "campaign" as const,
      ownerId: "mc1",
      period: "daily" as const,
      amount: 50,
      remaining: 20,
      currency: "USD",
    }
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAd({
            adId: "a1",
            metrics: { spend: 5, impressions: 500, clicks: 5, reach: 400 },
          }),
          metaAd({
            adId: "a2",
            metrics: { spend: 7, impressions: 700, clicks: 70, reach: 600 },
          }),
        ],
        metaRows: [
          campaignOf("mc1", {
            budget,
            metrics: { spend: 12, impressions: 1200, reach: 900 },
          }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1" }), count: 2 },
    ])

    const report = await ready({ level: "campaign", channel: "zalo" })

    expect(mocks.readNetworkData).toHaveBeenCalledWith(
      expect.objectContaining({ level: "campaign", isNarrowed: true }),
    )
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]?.networkData).toMatchObject({
      currency: "USD",
      spend: 5,
      impressions: 500,
      clicks: 5,
      ctr: 1,
      cpc: 1,
      reach: null,
      frequency: null,
      budget,
      status: "active",
    })
  })

  test("ad sets group their ads; ads Meta does not list and ad-less clicks are one unknown ad set per campaign", async () => {
    const adSet = metaRow({
      id: "s1",
      level: "adSet",
      name: "Set 1",
      adSetId: "s1",
      adSetName: "Set 1",
      metrics: { spend: 30, reach: 77 },
    })
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [metaAd({ adId: "a1", adSetId: "s1", adSetName: "Set 1" })],
        metaRows: [adSet],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ adKey: "a1", campaignId: "mc1" }), count: 3 },
      { ...group({ adKey: "a9", campaignId: "mc1" }), count: 2 },
      { ...group({ adKey: null, campaignId: "mc1" }), count: 1 },
    ])
    mocks.countPhonesByRow
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        phoneRow({ adKey: null, adSetId: "s1", campaignId: "mc1", count: 2 }),
        phoneRow({ adKey: null, adSetId: null, campaignId: "mc1", count: 1 }),
      ])

    const report = await ready({ level: "adSet", sortBy: "conversations" })

    expect(mocks.countPhonesByRow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grouping: {
          level: "adSet",
          parentsOfAd: [
            { network: "meta", adKey: "a1", campaignId: "mc1", adSetId: "s1" },
            { network: "meta", adKey: "a9", campaignId: "mc1", adSetId: null },
          ],
        },
      }),
    )
    expect(
      report.rows.map((row) => [
        row.key,
        row.adSetId,
        row.campaignId,
        row.name,
        row.conversations,
        row.phones,
      ]),
    ).toEqual([
      // A tie in conversations: by key.
      ["meta::mc1", null, "mc1", null, 3, 1],
      ["meta:s1", "s1", "mc1", "Set 1", 3, 2],
    ])
    expect(report.rows[0]?.networkData).toBeNull()
    expect(report.rows[1]?.networkData).toMatchObject({ spend: 30, reach: 77 })

    // The ads of one ad set; the ad shows its ad set.
    const ads = await ready({ adSetId: "s1" })
    expect(ads.rows.map((row) => [row.key, row.adSetName])).toEqual([
      ["meta:a1", "Set 1"],
    ])
  })

  test("distinct phones of the matching ad sets are recounted with their ad set keys", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAd({ adId: "a1", adSetId: "s1" }),
          metaAd({ adId: "a2", adSetId: "s2" }),
        ],
        metaRows: [
          metaRow({ id: "s1", level: "adSet", name: "Alpha", adSetId: "s1" }),
          metaRow({ id: "s2", level: "adSet", name: "Beta", adSetId: "s2" }),
        ],
      }),
    )
    mocks.countDistinctPhones.mockResolvedValue(3)

    const report = await ready({ level: "adSet", search: "alpha" })

    expect(report.totals.phones).toBe(3)
    expect(mocks.countDistinctPhones).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "perAdClick",
        grouping: expect.objectContaining({ level: "adSet" }),
        rows: [
          { network: "meta", adKey: null, adSetId: "s1", campaignId: "mc1" },
        ],
      }),
    )
  })

  test("totals: no reach or frequency; link clicks and actions only for one network; currencies apart", async () => {
    const ads = [
      metaAd({
        adId: "a1",
        metrics: { linkClicks: 4, leads: 2, purchaseValue: 30, reach: 9 },
      }),
      metaAd({
        adId: "a2",
        metrics: { linkClicks: 6, leads: null, purchaseValue: 10 },
      }),
      metaAd({
        adId: "a3",
        currency: "VND",
        metrics: { spend: 1000, linkClicks: 1 },
      }),
    ]
    mocks.readNetworkData.mockResolvedValue(network({ ads }))

    const all = await ready()
    expect(all.totals.networkByCurrency.map((t) => t.currency)).toEqual([
      "USD",
      "VND",
    ])
    const [usd] = all.totals.networkByCurrency
    expect(usd).not.toHaveProperty("reach")
    expect(usd).not.toHaveProperty("frequency")
    expect(usd).toMatchObject({ spend: 20, linkClicks: null, leads: null })

    const meta = await ready({ network: "meta" })
    expect(meta.totals.networkByCurrency[0]).toMatchObject({
      spend: 20,
      impressions: 2000,
      linkClicks: 10,
      linkCtr: 0.5,
      linkCpc: 2,
      leads: 2,
      purchaseValue: 40,
      purchaseRoas: 2,
    })
  })

  test("capabilities come per network of the report from its adapter", async () => {
    const coverage = (network: "meta" | "google" | "tiktok") => ({
      network,
      state: "notConnected" as const,
      dataLevel: null,
      metricBasis: null,
      timezone: null,
      dataAsOf: null,
      isStale: false,
    })
    mocks.readNetworkData.mockResolvedValue(
      network({
        coverage: [coverage("meta"), coverage("google"), coverage("tiktok")],
      }),
    )

    const report = await ready()

    const [meta, google, tiktok] = report.networkCapabilities
    expect(meta?.levels).toEqual(["campaign", "adSet", "ad"])
    expect(meta?.columns.reach).toMatchObject({ totals: "none" })
    expect(google?.levels).toEqual(["campaign", "adSet", "ad"])
    expect(google?.columns.reach?.levels).toEqual(["campaign"])
    expect(google?.columns.conversions).toMatchObject({
      totals: "singleNetwork",
    })
    expect(google?.columns.budgetRemaining).toBeUndefined()
    expect(meta?.columns.conversions).toBeUndefined()
    // TikTok (PR 5): every column at every level, its two conversation numbers apart, the switch and the advice (PR 7).
    expect(tiktok?.columns.reach?.levels).toEqual(["campaign", "adSet", "ad"])
    expect(tiktok?.columns.tiktokDirectMessageConversations).toMatchObject({
      totals: "singleNetwork",
    })
    expect(tiktok?.columns.tiktokMessagingAppConversations).toBeDefined()
    expect(tiktok?.columns.newMessagingConversations).toBeUndefined()
    expect(tiktok?.columns.budgetRemaining).toBeUndefined()
    expect(tiktok?.actions).toEqual({
      status: ["campaign", "adSet", "ad"],
      budget: ["campaign", "adSet"],
      copy: ["campaign"],
    })
    expect(tiktok?.operations).toEqual([
      "updateEntityStatus",
      "getEntityRecommendations",
    ])
  })
})

describe("getAdsAttributedAds tracking links", () => {
  /** A tracking link's ad row, as `readTrackingLinkData` builds it. */
  const linkRow = (
    id: string,
    spend: number | null,
    network: "zalo" | "line" | "telegram" = "zalo",
  ): AdsNetworkRow => ({
    ...metaRow({
      id: `at:${id}`,
      name: `Link ${id}`,
      campaignId: null,
      campaignName: null,
      adAccountId: "",
      currency: spend === null ? "" : "USD",
      configuredStatus: null,
      effectiveStatus: null,
      status: "unknown",
      hadDelivery: spend !== null,
      metrics: {
        spend: spend ?? 0,
        impressions: 0,
        clicks: 0,
        ctr: null,
        cpc: null,
        cpm: null,
      },
    }),
    network,
  })

  test("a customer from a tracking link counts for its link and network; its cost is the row's spend", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [metaAd({ adId: "a1" })],
        trackingLinkRows: [linkRow("7", 20), linkRow("8", null, "line")],
        coverage: [
          {
            network: "zalo",
            state: "connected",
            dataLevel: "ad",
            metricBasis: "native",
            timezone: "UTC",
            dataAsOf: "2026-12-03T00:00:00.000Z",
            isStale: false,
          },
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ network: "zalo", adKey: "at:7" }), count: 3 },
    ])
    mocks.countOrders.mockResolvedValue([
      orderGroup({ network: "zalo", adKey: "at:7", closedOrders: 2 }),
    ])

    const report = await ready({ sortBy: "conversations" })

    const link = report.rows.find((row) => row.key === "zalo:at:7")
    expect(link).toMatchObject({
      network: "zalo",
      adKey: "at:7",
      name: "Link 7",
      adAccountId: null,
      conversations: 3,
      closedOrders: 2,
    })
    expect(link?.networkData).toMatchObject({ spend: 20, currency: "USD" })
    // No cost entered for the range: unknown, never 0.
    const costless = report.rows.find((row) => row.key === "line:at:8")
    expect(costless?.name).toBe("Link 8")
    expect(costless?.networkData).toBeNull()
    expect(
      report.networkCapabilities.find((entry) => entry.network === "zalo")
        ?.columns,
    ).toEqual({
      spend: { levels: ["ad"], aggregation: "sum", totals: "sameCurrency" },
    })
  })

  test("typed spend adds to the currency's spend total without lowering the networks' CPM", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAd({ adId: "a1", metrics: { spend: 10, impressions: 1000 } }),
        ],
        trackingLinkRows: [linkRow("7", 20)],
      }),
    )

    const report = await ready()

    const usd = report.totals.networkByCurrency.find(
      (entry) => entry.currency === "USD",
    )
    expect(usd?.spend).toBe(30)
    expect(usd?.impressions).toBe(1000)
    // CPM of Meta's own delivery: 10 / 1000 impressions.
    expect(usd?.cpm).toBe(10)
  })

  test("a currency with only typed spend has no impressions or clicks total, never 0", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({ ads: [], trackingLinkRows: [linkRow("7", 20)] }),
    )

    const report = await ready({ network: "zalo" })

    expect(report.totals.networkByCurrency).toEqual([
      expect.objectContaining({
        currency: "USD",
        spend: 20,
        impressions: null,
        clicks: null,
        cpm: null,
      }),
    ])
  })
})

describe("getAdsAttributedAds TikTok", () => {
  /** A TikTok row of any level (an ad by default), as `readTiktokNetworkLevel` returns it. */
  const tiktokRow = (
    overrides: Partial<Omit<AdsNetworkRow, "metrics">> & {
      id: string
      metrics?: Partial<NetworkMetrics>
    },
  ): TiktokNetworkRow => ({
    ...metaRow({
      level: "ad",
      campaignId: "tc1",
      campaignName: "TikTok campaign",
      adSetId: "tg1",
      adSetName: "TikTok group",
      adAccountId: "700",
      currency: "VND",
      configuredStatus: "ENABLE",
      effectiveStatus: null,
      ...overrides,
      network: "tiktok",
    }),
    tiktok: {
      tiktokDirectMessageConversations: 5,
      tiktokMessagingAppConversations: 2,
    },
  })
  const upgradedAd = {
    id: "v2-1",
    clickedIds: ["v2-1", "c1", "c2"],
    campaignId: "tc1",
    adSetId: "tg1",
  }

  test("every creative of an Upgraded Smart+ ad is one ad row (quang-cao-8)", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        tiktokRows: [tiktokRow({ id: "v2-1", name: "The ad" })],
        tiktokAdRefs: [upgradedAd],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ network: "tiktok", adKey: "c1" }), count: 2 },
      { ...group({ network: "tiktok", adKey: "c2" }), count: 3 },
    ])
    mocks.countOrders.mockResolvedValue([
      orderGroup({ network: "tiktok", adKey: "c2", closedOrders: 1 }),
    ])
    // The phone read groups by the ad already (the aliases go to SQL).
    mocks.countPhonesByRow.mockResolvedValue([
      phoneRow({ network: "tiktok", adKey: "v2-1", count: 4 }),
    ])

    const report = await ready({ network: "tiktok" })

    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({
      key: "tiktok:v2-1",
      adKey: "v2-1",
      name: "The ad",
      campaignId: "tc1",
      adSetId: "tg1",
      adAccountId: "700",
      conversations: 5,
      phones: 4,
      closedOrders: 1,
      clickedAdKeys: ["v2-1", "c1", "c2"],
    })
    expect(report.rows[0]?.networkData).toMatchObject({
      currency: "VND",
      tiktokDirectMessageConversations: 5,
      tiktokMessagingAppConversations: 2,
      // TikTok's status is its switch, as Google's.
      status: null,
      configuredStatus: "ENABLE",
    })
    expect(mocks.countPhonesByRow).toHaveBeenCalledWith(
      expect.objectContaining({
        grouping: {
          level: "ad",
          adKeyAliases: [
            { network: "tiktok", adKey: "c1", canonical: "v2-1" },
            { network: "tiktok", adKey: "c2", canonical: "v2-1" },
          ],
        },
      }),
    )
  })

  test.each([
    { creatives: 99, over: false },
    { creatives: 100, over: true },
  ])("an ad with $creatives creatives (+ its own key) over the cap: $over", async ({
    creatives,
    over,
  }) => {
    const ids = Array.from({ length: creatives }, (_, i) => `c${i}`)
    mocks.readNetworkData.mockResolvedValue(
      network({
        tiktokRows: [tiktokRow({ id: "v2-1", name: "The ad" })],
        tiktokAdRefs: [{ ...upgradedAd, clickedIds: ["v2-1", ...ids] }],
      }),
    )
    mocks.countConversations.mockResolvedValue(
      ids.map((adKey) => ({
        ...group({ network: "tiktok", adKey }),
        count: 1,
      })),
    )

    const report = await ready({ network: "tiktok" })
    const row = report.rows[0]

    if (over) {
      // Never cut: the list is dropped and the row says so.
      expect(row?.clickedAdKeys).toBeUndefined()
      expect(row?.clickedContactsUnavailable).toBe(true)
    } else {
      expect(row?.clickedAdKeys).toHaveLength(creatives + 1)
      expect(row?.clickedContactsUnavailable).toBeUndefined()
    }
  })

  test("a campaign row gets the clicks on its ads' creatives; the phone recount maps them too", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        tiktokRows: [
          tiktokRow({
            id: "tc1",
            level: "campaign",
            adSetId: null,
            adSetName: null,
            name: "TikTok campaign",
          }),
        ],
        tiktokAdRefs: [upgradedAd],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ network: "tiktok", adKey: "c1" }), count: 2 },
    ])

    const report = await ready({ level: "campaign", network: "tiktok" })

    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({
      key: "tiktok:tc1",
      conversations: 2,
    })
    expect(mocks.countPhonesByRow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grouping: expect.objectContaining({
          level: "campaign",
          parentsOfAd: [
            {
              network: "tiktok",
              adKey: "v2-1",
              campaignId: "tc1",
              adSetId: "tg1",
            },
          ],
          adKeyAliases: expect.arrayContaining([
            { network: "tiktok", adKey: "c1", canonical: "v2-1" },
          ]),
        }),
      }),
    )
  })

  test("a clicked id TikTok does not list keeps its own row", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({ tiktokAdRefs: [upgradedAd] }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...group({ network: "tiktok", adKey: "gone" }), count: 1 },
    ])

    const report = await ready({ network: "tiktok" })

    expect(report.rows.map((row) => row.key)).toEqual(["tiktok:gone"])
    expect(report.rows[0]?.networkData).toBeNull()
  })

  test("currencies are never mixed; the two conversation numbers total only for one network", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [metaAd({ adId: "a1" })],
        tiktokRows: [
          tiktokRow({ id: "v2-1", metrics: { spend: 100_000 } }),
          tiktokRow({ id: "m1", metrics: { spend: 50_000 } }),
        ],
      }),
    )

    const all = await ready()
    expect(
      all.totals.networkByCurrency.map((entry) => [
        entry.currency,
        entry.spend,
        entry.tiktokDirectMessageConversations,
      ]),
    ).toEqual([
      ["USD", 10, null],
      ["VND", 150_000, null],
    ])

    // `readNetworkData` reads only the chosen network.
    mocks.readNetworkData.mockResolvedValue(
      network({
        tiktokRows: [
          tiktokRow({ id: "v2-1", metrics: { spend: 100_000 } }),
          tiktokRow({ id: "m1", metrics: { spend: 50_000 } }),
        ],
      }),
    )
    const tiktok = await ready({ network: "tiktok" })
    expect(tiktok.totals.networkByCurrency).toEqual([
      expect.objectContaining({
        currency: "VND",
        spend: 150_000,
        tiktokDirectMessageConversations: 10,
        tiktokMessagingAppConversations: 4,
      }),
    ])
  })
})

describe("buildAdsAttributedAdsWithSources", () => {
  const SOURCES: ReportingSources = {
    accounts: [],
    selectedAccountIds: null,
    accountsComplete: true,
    sources: [],
    sourcesFingerprint: "fp1",
    candidatesFor: () => [],
    listedSourcesFor: () => [],
    verifiedSources: [],
    unusableSources: [],
    unreadSources: [],
  }

  test("hands on the reporting sources of the Meta read with a ready report, so the caller never resolves them again", async () => {
    mocks.readNetworkData.mockResolvedValue(network({ metaSources: SOURCES }))

    const built = await buildAdsAttributedAdsWithSources({
      ...request,
      level: "ad",
      network: "meta",
    })

    expect(built.report.state).toBe("ready")
    expect(built.metaSources).toBe(SOURCES)
  })

  test("a range too long once widened to whole days has no sources: Meta was never asked", async () => {
    // 366 days in UTC, 367 whole days in the workspace timezone (UTC+7).
    mocks.listTimezones.mockResolvedValue([
      { id: "1", timezone: "Asia/Ho_Chi_Minh" },
    ])

    const built = await buildAdsAttributedAdsWithSources({
      ...request,
      from: "2025-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
    })

    expect(built.report).toEqual({ state: "tooLarge", reason: "rangeTooLong" })
    expect(built.metaSources).toBeUndefined()
    expect(mocks.readNetworkData).not.toHaveBeenCalled()
  })
})

import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  mocks as harness,
  resetAdsReportMocks,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// The TikTok Ads reporting adapter (stage 1 PR 5). TikTok itself is a fake:
// each integration read answers from `server` as TikTok's v1.3 docs show it
// (the exact query strings are tested in integrations/tiktok-ads). The
// connection is faked; the snapshot store, coalescing, the request gate and
// the throttle gates run for real on the shared in-memory Redis.
// ---------------------------------------------------------------------------

const tiktok = vi.hoisted(() => ({
  readReportingAccess: vi.fn(),
  getAdvertiserInfo: vi.fn(),
  listCampaignsPage: vi.fn(),
  listAdGroupsPage: vi.fn(),
  listAdsPage: vi.fn(),
  listSmartPlusAdsByIds: vi.fn(),
  readReportPage: vi.fn(),
}))

vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: {
    getAdAccountSelection: async () => ({ meta: null, tiktok: null }),
  },
}))
// The write adapters are loaded with the reader; their inventory write is not part of these tests.
vi.mock("../src/ads-entity-management/inventory-record", () => ({
  recordStatusInInventory: vi.fn(),
  recordFieldsInInventory: vi.fn(),
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("../src/ads-conversion", async () => ({
  ...(await import("./helpers/ads-report-harness")).conversationCountsModule,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const { mocks: fakes } = await import("./helpers/ads-report-harness")
  return {
    ...(await importOriginal<
      typeof import("@chatbotx.io/database/repositories")
    >()),
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    ...(await import("./helpers/ads-report-harness")).insightReadsModule,
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
  }
})
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/utils/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils/crypto")>()),
  ...(await import("./helpers/ads-report-harness")).sha256Module,
}))
vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-tiktok-ads")
  >()),
  getAdvertiserInfo: tiktok.getAdvertiserInfo,
  listCampaignsPage: tiktok.listCampaignsPage,
  listAdGroupsPage: tiktok.listAdGroupsPage,
  listAdsPage: tiktok.listAdsPage,
  listSmartPlusAdsByIds: tiktok.listSmartPlusAdsByIds,
  readReportPage: tiktok.readReportPage,
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: tiktok.readReportingAccess,
  },
}))

import { TiktokAdsException } from "@chatbotx.io/integration-tiktok-ads"
import {
  readTiktokNetworkLevel,
  tiktokReportingAdapter,
} from "../src/ads-analytics/tiktok-network-adapter"

const TOKEN = "secret-token"
const WEEK = { from: "2026-12-01", to: "2026-12-07" }
const YEAR_366 = { from: "2025-12-01", to: "2026-12-01" }
type ReportRequest = {
  advertiserId: string
  level: "campaign" | "adGroup" | "ad"
  startDate: string
  endDate: string
  campaignIds?: string[]
  page: number
}

const metrics = (overrides: Record<string, unknown> = {}) => ({
  spend: 100,
  impressions: 1000,
  reach: 800,
  clicks: 50,
  websitePurchases: 2,
  websitePurchaseValue: 300,
  comments: 4,
  directMessageConversations: 6,
  messagingAppConversations: 3,
  ...overrides,
})

const reportRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  campaignId: "c1",
  campaignName: "Spring",
  adGroupId: "g1",
  adGroupName: "VN",
  adName: null,
  metrics: metrics(),
  ...overrides,
})

/** The fake TikTok: what each endpoint answers. */
const server = vi.hoisted(() => ({
  campaigns: [] as unknown[],
  adGroups: [] as unknown[],
  ads: [] as unknown[],
  report: (
    _request: ReportRequest,
  ): {
    rows: unknown[]
    totalPage: number
    truncated: boolean
  } => ({ rows: [], totalPage: 1, truncated: false }),
}))

const reportCalls = (): ReportRequest[] =>
  tiktok.readReportPage.mock.calls.map(([, request]) => request)

const level = (
  adsLevel: "campaign" | "adSet" | "ad",
  range: { from: string; to: string } = WEEK,
) => readTiktokNetworkLevel({ workspaceId: "1", level: adsLevel, ...range })

type Level = Extract<Awaited<ReturnType<typeof level>>, { rows: unknown }>
const served = async (
  adsLevel: "campaign" | "adSet" | "ad",
  range?: { from: string; to: string },
): Promise<Level> => {
  const result = await level(adsLevel, range)
  if ("failure" in result) {
    throw new Error(`failed: ${JSON.stringify(result.failure)}`)
  }
  return result
}

beforeEach(() => {
  resetAdsReportMocks()
  tiktok.readReportingAccess.mockReset().mockResolvedValue({
    kind: "connected",
    row: {
      id: "it-1",
      updatedAt: new Date("2026-12-20T00:00:00Z"),
      advertisers: [{ advertiserId: "700", name: "Shop" }],
    },
    accessToken: TOKEN,
    appId: "app-1",
  })
  tiktok.getAdvertiserInfo
    .mockReset()
    .mockImplementation((_token: string, ids: string[]) =>
      Promise.resolve(
        ids.map((advertiserId) => ({
          advertiserId,
          name: `Adv ${advertiserId}`,
          currency: advertiserId === "701" ? "USD" : "VND",
          timezone: "Asia/Ho_Chi_Minh",
        })),
      ),
    )
  server.campaigns = [
    {
      id: "c1",
      name: "Spring",
      operationStatus: "ENABLE",
      automationType: "MANUAL",
      budget: { mode: "BUDGET_MODE_TOTAL", amount: 5000 },
    },
  ]
  server.adGroups = [
    {
      id: "g1",
      name: "VN",
      campaignId: "c1",
      operationStatus: "DISABLE",
      automationType: "MANUAL",
      budget: { mode: "BUDGET_MODE_DAY", amount: 50 },
    },
  ]
  server.ads = []
  server.report = () => ({ rows: [], totalPage: 1, truncated: false })
  tiktok.listCampaignsPage
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ items: server.campaigns, totalPage: 1 }),
    )
  tiktok.listAdGroupsPage
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ items: server.adGroups, totalPage: 1 }),
    )
  tiktok.listAdsPage
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ items: server.ads, totalPage: 1 }),
    )
  tiktok.listSmartPlusAdsByIds
    .mockReset()
    .mockImplementation((_token: string, _adv: string, ids: string[]) =>
      Promise.resolve(
        ids.map((smartPlusAdId) => ({
          smartPlusAdId,
          name: `Ad ${smartPlusAdId}`,
          operationStatus: "DISABLE",
          secondaryStatus: null,
        })),
      ),
    )
  tiktok.readReportPage
    .mockReset()
    .mockImplementation((_token: string, request: ReportRequest) =>
      Promise.resolve(server.report(request)),
    )
})

describe("the adapter", () => {
  test("TikTok reads every level; its row actions are the switch and the advice (PR 7)", () => {
    const adapter = tiktokReportingAdapter
    expect(adapter.network).toBe("tiktok")
    expect(adapter.capabilities.actions).toEqual({
      status: ["campaign", "adSet", "ad"],
      budget: ["campaign", "adSet"],
      copy: ["campaign"],
    })
    expect(adapter.capabilities.columns.reach).toEqual({
      levels: ["campaign", "adSet", "ad"],
      aggregation: "none",
      totals: "none",
    })
    expect(adapter.capabilities.columns.linkClicks).toBeUndefined()
    expect(adapter.capabilities.columns.budgetRemaining).toBeUndefined()
    expect(adapter.updateEntityStatus).toBeTypeOf("function")
    expect(adapter.readRecommendations).toBeTypeOf("function")
  })
})

describe("campaign level", () => {
  test("a deleted campaign (secondary status or DELETE switch) is a deleted row, with or without delivery", async () => {
    server.campaigns = [
      {
        id: "gone",
        name: "Gone",
        operationStatus: "ENABLE",
        secondaryStatus: "CAMPAIGN_STATUS_DELETE",
        automationType: "MANUAL",
        budget: null,
      },
      {
        id: "gone-switch",
        name: "Gone too",
        operationStatus: "DELETE",
        secondaryStatus: null,
        automationType: "MANUAL",
        budget: null,
      },
      {
        id: "live",
        name: "Live",
        operationStatus: "ENABLE",
        secondaryStatus: "CAMPAIGN_STATUS_ENABLE",
        automationType: "MANUAL",
        budget: null,
      },
    ]
    server.report = () => ({
      rows: [reportRow("gone")],
      totalPage: 1,
      truncated: false,
    })

    const { rows } = await served("campaign")
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))

    expect(byId.gone).toMatchObject({
      status: "deleted",
      configuredStatus: "DELETE",
      hadDelivery: true,
    })
    expect(byId["gone-switch"]).toMatchObject({
      status: "deleted",
      hadDelivery: false,
    })
    expect(byId.live).toMatchObject({ status: "active", hadDelivery: false })
  })

  test("one report per level with the advertiser's dates; numbers, budget and switch", async () => {
    server.report = () => ({
      rows: [reportRow("c1")],
      totalPage: 1,
      truncated: false,
    })

    const result = await served("campaign")

    expect(reportCalls()).toEqual([
      {
        advertiserId: "700",
        level: "campaign",
        startDate: "2026-12-01",
        endDate: "2026-12-07",
        page: 1,
      },
    ])
    expect(tiktok.readReportPage.mock.calls[0]?.[0]).toBe(TOKEN)
    expect(result.timezone).toBe("Asia/Ho_Chi_Minh")
    expect(result.rows).toEqual([
      expect.objectContaining({
        network: "tiktok",
        level: "campaign",
        id: "c1",
        name: "Spring",
        adAccountId: "700",
        currency: "VND",
        configuredStatus: "ENABLE",
        status: "active",
        hadDelivery: true,
        budget: {
          ownerLevel: "campaign",
          ownerId: "c1",
          period: "lifetime",
          amount: 5000,
          remaining: null,
          currency: "VND",
        },
        metrics: expect.objectContaining({
          spend: 100,
          impressions: 1000,
          reach: 800,
          clicks: 50,
          ctr: 5,
          cpc: 2,
          cpm: 100,
          purchases: 2,
          purchaseValue: 300,
          purchaseRoas: 3,
          comments: 4,
          linkClicks: null,
          messagingConversationsStarted: null,
        }),
        tiktok: {
          tiktokDirectMessageConversations: 6,
          tiktokMessagingAppConversations: 3,
        },
      }),
    ])
  })

  test("pages are read to the last one", async () => {
    server.report = (request) => ({
      rows: [reportRow(`c${request.page}`)],
      totalPage: 3,
      truncated: false,
    })

    const result = await served("campaign")

    expect(reportCalls().map((call) => call.page)).toEqual([1, 2, 3])
    expect(result.rows.map((row) => row.id).sort()).toEqual(["c1", "c2", "c3"])
  })

  test("a campaign listed without delivery is a row with no numbers", async () => {
    const result = await served("campaign")
    expect(result.rows[0]).toMatchObject({
      id: "c1",
      hadDelivery: false,
      metrics: expect.objectContaining({ spend: 0, reach: null }),
    })
  })
})

describe("ad set (ad group) level", () => {
  test("ad groups are the ad set rows; a campaign budget wins over the ad group's", async () => {
    server.report = () => ({
      rows: [reportRow("g1")],
      totalPage: 1,
      truncated: false,
    })

    const result = await served("adSet")

    expect(reportCalls()[0]?.level).toBe("adGroup")
    expect(result.rows[0]).toMatchObject({
      level: "adSet",
      id: "g1",
      name: "VN",
      adSetId: "g1",
      adSetName: "VN",
      campaignId: "c1",
      campaignName: "Spring",
      configuredStatus: "DISABLE",
      status: "paused",
      budget: { ownerLevel: "campaign", period: "lifetime" },
    })
  })

  test("without a campaign budget the ad group's daily budget is shown", async () => {
    server.campaigns = [
      {
        id: "c1",
        name: "Spring",
        operationStatus: "ENABLE",
        budget: { mode: "BUDGET_MODE_INFINITE", amount: 0 },
      },
    ]
    const result = await served("adSet")
    expect(result.rows[0]?.budget).toMatchObject({
      ownerLevel: "adSet",
      ownerId: "g1",
      period: "daily",
      amount: 50,
    })
  })
})

describe("ad level", () => {
  const upgradedCreatives = [
    {
      adId: "cr1",
      adIdV2: null,
      smartPlusAdId: "v2-1",
      name: "Creative 1",
      campaignId: "c1",
      adGroupId: "g1",
      automationType: "UPGRADED_SMART_PLUS_CREATIVE",
      operationStatus: "ENABLE",
    },
    {
      adId: "cr2",
      adIdV2: null,
      smartPlusAdId: "v2-1",
      name: "Creative 2",
      campaignId: "c1",
      adGroupId: "g1",
      automationType: "UPGRADED_SMART_PLUS_CREATIVE",
      operationStatus: "ENABLE",
    },
  ]
  const manualAd = {
    adId: "m1",
    adIdV2: "m1",
    smartPlusAdId: null,
    name: "Manual",
    campaignId: "c1",
    adGroupId: "g1",
    automationType: "MANUAL",
    operationStatus: "ENABLE",
  }

  test("an Upgraded Smart+ ad's creatives add up into one ad row (quang-cao-8)", async () => {
    server.ads = [...upgradedCreatives, manualAd]
    server.report = () => ({
      rows: [
        reportRow("cr1", { metrics: metrics({ spend: 60, clicks: 30 }) }),
        reportRow("cr2", { metrics: metrics({ spend: 40, clicks: 20 }) }),
        reportRow("m1", { adName: "Manual" }),
      ],
      totalPage: 1,
      truncated: false,
    })

    const result = await served("ad")

    expect(tiktok.listSmartPlusAdsByIds).toHaveBeenCalledWith(TOKEN, "700", [
      "v2-1",
    ])
    const byId = new Map(result.rows.map((row) => [row.id, row]))
    expect([...byId.keys()].sort()).toEqual(["m1", "v2-1"])
    expect(byId.get("v2-1")).toMatchObject({
      name: "Ad v2-1",
      // The ad's own switch from /smart_plus/ad/get/, never a creative's.
      configuredStatus: "DISABLE",
      status: "paused",
      adSetId: "g1",
      adSetName: "VN",
      metrics: expect.objectContaining({
        spend: 100,
        clicks: 50,
        // People seen by two creatives cannot be added up.
        reach: null,
      }),
      tiktok: {
        tiktokDirectMessageConversations: 12,
        tiktokMessagingAppConversations: 6,
      },
    })
    expect(byId.get("m1")?.metrics.reach).toBe(800)
    expect(result.adRefs).toEqual(
      expect.arrayContaining([
        {
          id: "v2-1",
          clickedIds: ["v2-1", "cr1", "cr2"],
          campaignId: "c1",
          adSetId: "g1",
          adAccountId: "700",
        },
        {
          id: "m1",
          clickedIds: ["m1"],
          campaignId: "c1",
          adSetId: "g1",
          adAccountId: "700",
        },
      ]),
    )
  })

  test.each([
    ["deleted creative first", ["DELETE", "ENABLE"]],
    ["live creative first", ["ENABLE", "DELETE"]],
  ])("one deleted creative does not delete the Smart+ ad (%s)", async (_name, [
    first,
    second,
  ]) => {
    server.ads = [
      { ...upgradedCreatives[0], operationStatus: first },
      { ...upgradedCreatives[1], operationStatus: second },
    ]
    tiktok.listSmartPlusAdsByIds.mockImplementation(
      (_t: string, _a: string, ids: string[]) =>
        Promise.resolve(
          ids.map((smartPlusAdId) => ({
            smartPlusAdId,
            name: "Ad",
            operationStatus: "ENABLE",
            secondaryStatus: "AD_STATUS_DELIVERY_OK",
          })),
        ),
    )
    const { rows } = await served("ad")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: "v2-1",
      status: "active",
      hadDelivery: false,
    })
  })

  test.each([
    ["with delivery", true],
    ["without delivery", false],
  ])("a deleted Smart+ ad is a deleted row though its creatives say ENABLE (%s)", async (_name, delivered) => {
    server.ads = [...upgradedCreatives]
    server.report = () => ({
      rows: delivered ? [reportRow("cr1")] : [],
      totalPage: 1,
      truncated: false,
    })
    tiktok.listSmartPlusAdsByIds.mockImplementation(
      (_t: string, _a: string, ids: string[]) =>
        Promise.resolve(
          ids.map((smartPlusAdId) => ({
            smartPlusAdId,
            name: "Ad",
            operationStatus: "ENABLE",
            secondaryStatus: "STATUS_DELETE",
          })),
        ),
    )
    const { rows } = await served("ad")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: "v2-1",
      status: "deleted",
      hadDelivery: delivered,
    })
  })

  test("a deleted ad TikTok no longer lists keeps its report row (STATUS_ALL)", async () => {
    server.report = () => ({
      rows: [reportRow("gone", { adName: "Old ad" })],
      totalPage: 1,
      truncated: false,
    })
    const result = await served("ad")
    expect(result.rows[0]).toMatchObject({
      id: "gone",
      name: "Old ad",
      campaignId: "c1",
      status: "unknown",
    })
  })
})

describe("range rules (an-toan-5)", () => {
  test("366 days are two reads of at most 365 days; numbers add up, reach is '-'", async () => {
    server.report = () => ({
      rows: [reportRow("c1")],
      totalPage: 1,
      truncated: false,
    })

    const result = await served("campaign", YEAR_366)

    expect(reportCalls().map((call) => [call.startDate, call.endDate])).toEqual(
      [
        ["2025-12-01", "2026-11-30"],
        ["2026-12-01", "2026-12-01"],
      ],
    )
    expect(result.readInParts).toBe(true)
    expect(result.rows[0]?.metrics).toMatchObject({
      spend: 200,
      impressions: 2000,
      reach: null,
      purchaseRoas: 3,
    })
    expect(result.rows[0]?.tiktok.tiktokDirectMessageConversations).toBe(12)
  })

  test("a range over our limit is refused before any read", async () => {
    const result = await level("campaign", {
      from: "2025-01-01",
      to: "2026-12-31",
    })
    expect(result).toEqual({
      failure: { state: "tooLarge", reason: "rangeTooLong" },
    })
    expect(tiktok.readReportPage).not.toHaveBeenCalled()
  })
})

describe("over 20,000 ads (X-Tt-Ads-Throttle)", () => {
  test("a cut read is thrown away and read again by campaign, 100 ids a request", async () => {
    server.adGroups = []
    server.campaigns = Array.from({ length: 150 }, (_, index) => ({
      id: `c${index}`,
      name: null,
      operationStatus: "ENABLE",
      budget: null,
    }))
    server.report = (request) =>
      request.campaignIds
        ? {
            rows: request.campaignIds.map((id) =>
              reportRow(id, { campaignId: id }),
            ),
            totalPage: 1,
            truncated: false,
          }
        : { rows: [reportRow("c0")], totalPage: 1, truncated: true }

    const result = await served("campaign")

    const parts = reportCalls().map((call) => call.campaignIds?.length ?? null)
    expect(parts).toEqual([null, 100, 50])
    // Every campaign once: the cut read's rows were never kept.
    expect(result.rows.filter((row) => row.hadDelivery)).toHaveLength(150)
    expect(result.rows.find((row) => row.id === "c0")?.metrics.spend).toBe(100)
  })

  test("a part still cut is halved; one campaign still cut is tooManyAds, never a cut total", async () => {
    server.campaigns = [
      { id: "big", name: null, operationStatus: "ENABLE", budget: null },
      { id: "small", name: null, operationStatus: "ENABLE", budget: null },
    ]
    server.adGroups = []
    server.report = (request) =>
      !request.campaignIds || request.campaignIds.includes("big")
        ? { rows: [], totalPage: 1, truncated: true }
        : { rows: [reportRow("small")], totalPage: 1, truncated: false }

    const result = await level("campaign")

    expect(reportCalls().map((call) => call.campaignIds ?? null)).toEqual([
      null,
      ["big", "small"],
      ["big"],
    ])
    expect(result).toEqual({
      failure: { state: "tooLarge", reason: "tooManyAds" },
    })
  })
})

describe("advertisers and currencies", () => {
  test("each advertiser keeps its currency; one that fails leaves only its rows out", async () => {
    tiktok.readReportingAccess.mockResolvedValue({
      kind: "connected",
      row: {
        id: "it-1",
        updatedAt: new Date("2026-12-20T00:00:00Z"),
        advertisers: [
          { advertiserId: "700", name: "VN shop" },
          { advertiserId: "701", name: "US shop" },
          { advertiserId: "702", name: "Gone" },
        ],
      },
      accessToken: TOKEN,
      appId: "app-1",
    })
    server.report = (request) => {
      if (request.advertiserId === "702") {
        throw new TiktokAdsException("No permission", 40_001)
      }
      return {
        rows: [reportRow(`c-${request.advertiserId}`)],
        totalPage: 1,
        truncated: false,
      }
    }
    server.campaigns = []

    const result = await served("campaign")

    expect(
      result.rows.map((row) => [row.id, row.adAccountId, row.currency]),
    ).toEqual([
      ["c-700", "700", "VND"],
      ["c-701", "701", "USD"],
    ])
    expect(result.failedAdvertisers).toEqual([
      { advertiserId: "702", failure: { state: "adAccountNotFound" } },
    ])
  })

  const twoAdvertisers = () =>
    tiktok.readReportingAccess.mockResolvedValue({
      kind: "connected",
      row: {
        id: "it-1",
        updatedAt: new Date("2026-12-20T00:00:00Z"),
        advertisers: [
          { advertiserId: "700", name: "Gone" },
          { advertiserId: "701", name: "US shop" },
        ],
      },
      accessToken: TOKEN,
      appId: "app-1",
    })
  const reportsOf = (advertiserId: string) =>
    reportCalls().filter((request) => request.advertiserId === advertiserId)
      .length

  test("a partial snapshot is fresh for a minute only, so the missing advertiser is tried again", async () => {
    twoAdvertisers()
    server.report = (request) => {
      if (request.advertiserId === "701") {
        throw new TiktokAdsException("Advertiser QPS", 40_133)
      }
      return { rows: [reportRow("c-700")], totalPage: 1, truncated: false }
    }
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      const first = await served("campaign")
      expect(first.failedAdvertisers).toHaveLength(1)
      const sent = reportsOf("700")

      clock.mockReturnValue(now + 30_000)
      await served("campaign")
      expect(reportsOf("700")).toBe(sent)

      clock.mockReturnValue(now + 90_000)
      await served("campaign")
      expect(reportsOf("700")).toBeGreaterThan(sent)
    } finally {
      clock.mockRestore()
    }
  })

  test("a temporary failure of any advertiser, not only the first, serves the older complete snapshot", async () => {
    twoAdvertisers()
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    try {
      server.report = (request) => ({
        rows: [reportRow(`c-${request.advertiserId}`)],
        totalPage: 1,
        truncated: false,
      })
      expect((await served("campaign")).failedAdvertisers).toEqual([])

      // Past the 60 minutes of freshness: 700 lost its permission, 701 is throttled.
      clock.mockReturnValue(now + 61 * 60 * 1000)
      server.report = (request) => {
        if (request.advertiserId === "700") {
          throw new TiktokAdsException("No permission", 40_001)
        }
        throw new TiktokAdsException("Advertiser QPS", 40_133)
      }
      const result = await served("campaign")

      expect(result.rows.map((row) => row.id)).toEqual(
        expect.arrayContaining(["c-700", "c-701"]),
      )
      expect(result.failedAdvertisers).toEqual([])
      expect(result.staleFailure).toMatchObject({ state: "unavailable" })
    } finally {
      clock.mockRestore()
    }
  })

  test("an advertiser without a currency is never shown in another one", async () => {
    tiktok.getAdvertiserInfo.mockResolvedValue([
      { advertiserId: "700", name: "Shop", currency: null, timezone: null },
    ])
    const result = await level("campaign")
    expect(result).toEqual({ failure: { state: "adAccountNotFound" } })
    expect(tiktok.readReportPage).not.toHaveBeenCalled()
  })
})

describe("connection, failures and the request gate", () => {
  test("no connection, unreadable token, missing app credential", async () => {
    tiktok.readReportingAccess.mockResolvedValueOnce({ kind: "notConnected" })
    expect(await level("campaign")).toEqual({
      failure: { state: "notConnected" },
    })
    tiktok.readReportingAccess.mockResolvedValueOnce({ kind: "unreadable" })
    expect(await level("campaign")).toEqual({
      failure: { state: "reconnectRequired" },
    })
    tiktok.readReportingAccess.mockResolvedValueOnce({
      kind: "credentialMissing",
    })
    expect(await level("campaign")).toEqual({
      failure: { state: "unavailable", reason: "providerUnavailable" },
    })
  })

  test("an invalid token is a reconnect", async () => {
    tiktok.listCampaignsPage.mockRejectedValue(
      new TiktokAdsException("Invalid access token", 40_105),
    )
    expect(await level("campaign")).toEqual({
      failure: { state: "reconnectRequired" },
    })
  })

  test("40100 parks the endpoint for 5 minutes; the next read is refused without calling TikTok", async () => {
    server.report = () => {
      throw new TiktokAdsException("Too many requests", 40_100)
    }
    expect(await level("campaign")).toEqual({
      failure: {
        state: "unavailable",
        reason: "appThrottled",
        retryAfterSeconds: 300,
      },
    })
    const sent = tiktok.readReportPage.mock.calls.length

    const again = await level("campaign", {
      from: "2026-11-01",
      to: "2026-11-07",
    })
    expect(again).toMatchObject({
      failure: { state: "unavailable", reason: "appThrottled" },
    })
    expect(tiktok.readReportPage.mock.calls.length).toBe(sent)
  })

  test("40133 parks only that advertiser's path", async () => {
    server.report = () => {
      throw new TiktokAdsException("Advertiser QPS", 40_133)
    }
    expect(await level("campaign")).toEqual({
      failure: {
        state: "unavailable",
        reason: "accountThrottled",
        retryAfterSeconds: 300,
      },
    })
    expect(
      [...harness.kv.keys()].filter((key) =>
        key.startsWith("ads:throttle:tiktok:"),
      ),
    ).toEqual(["ads:throttle:tiktok:adv:700:report/integrated/get"])
  })

  test("a fresh snapshot is served without asking TikTok again", async () => {
    await served("campaign")
    const sent = tiktok.readReportPage.mock.calls.length
    await served("campaign")
    expect(tiktok.readReportPage.mock.calls.length).toBe(sent)
  })

  test("the token never reaches a log or a snapshot", async () => {
    server.report = () => ({
      rows: [reportRow("c1")],
      totalPage: 1,
      truncated: false,
    })
    await served("campaign")
    for (const [, entry] of harness.kv) {
      expect(entry.value).not.toContain(TOKEN)
    }
  })
})

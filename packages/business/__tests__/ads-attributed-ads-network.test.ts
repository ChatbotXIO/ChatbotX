import { beforeEach, describe, expect, test, vi } from "vitest"
import { ConversionsRequestError } from "../src/conversions/errors"

const mocks = vi.hoisted(() => ({
  readMetaNetworkLevel: vi.fn(),
  readGoogleNetworkLevel: vi.fn(),
  readTiktokNetworkLevel: vi.fn(),
  listTrackingLinks: vi.fn(),
  listCostEntries: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/ads-tracking-link", () => ({
  adsTrackingLinkRepository: { list: mocks.listTrackingLinks },
  adsCostEntryRepository: { list: mocks.listCostEntries },
}))

vi.mock("../src/ads-analytics/meta-network-adapter", async () => ({
  networkMetricsOfRow: (
    await vi.importActual<
      typeof import("../src/ads-analytics/meta-network-adapter")
    >("../src/ads-analytics/meta-network-adapter")
  ).networkMetricsOfRow,
}))
vi.mock("../src/ads-analytics/network-adapter", () => ({
  ADS_REPORTING_ADAPTERS: {
    meta: { readLevel: mocks.readMetaNetworkLevel },
    google: { readLevel: mocks.readGoogleNetworkLevel },
    tiktok: { readLevel: mocks.readTiktokNetworkLevel },
  },
  adsAdapterOf: () => null,
}))

const { readNetworkData } = await import(
  "../src/ads-attribution/attributed-ads-network"
)

const days = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-03T00:00:00Z"),
  firstDay: "2026-12-01",
  lastDay: "2026-12-02",
}
type Health = "connected" | "reconnectRequired" | "temporarilyUnavailable"
const sourcesOf = (health: Health[] = ["connected"]) => ({
  accounts: [],
  accountsComplete: true,
  sources: health.map((entry) => ({ kind: "workspace", health: entry })),
})

const METRICS = {
  spend: 1,
  impressions: 10,
  reach: 5,
  frequency: 2,
  clicks: 1,
  ctr: 10,
  cpc: 1,
  cpm: 100,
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
}

const adRow = (
  adId: string,
  pageId: string | null = null,
  creative: { id: string; name: string } | null = null,
) => ({
  adId,
  adName: adId,
  adAccountId: "act_1",
  pageId,
  creativeId: creative?.id ?? null,
  creativeName: creative?.name ?? null,
  campaignId: "c1",
  campaignName: "C1",
  adSetId: "s1",
  adSetName: "S1",
  conversations: 9,
  costPerConversation: null,
  ...METRICS,
})

const LIVE_INSIGHTS = {
  coverage: "none",
  delivery: { source: "live", dataAsOf: null },
  isDelayed: false,
  reach: { source: "live" },
}

const STORED_INSIGHTS = {
  coverage: "complete",
  delivery: { source: "stored", dataAsOf: 9000 },
  isDelayed: true,
  reach: { source: "unavailable" },
}

type Part = {
  insights?: typeof LIVE_INSIGHTS | typeof STORED_INSIGHTS
  builtAt?: number
  timezone?: string
  adAccounts?: { id: string; included: boolean; reason?: string }[]
  accountsComplete?: false
}

const groupOf = (input: {
  currency?: string
  accountCount?: number
  ads?: Part & { rows?: ReturnType<typeof adRow>[] }
  level?: Part
  staleFailure?: {
    state: "unavailable"
    reason: string
    retryAfterSeconds: number
  }
  failure?: { state: string; reason?: string }
}) => {
  const currency = input.currency ?? "USD"
  if (input.failure) {
    return {
      currency,
      accountCount: input.accountCount ?? 1,
      ads: { failure: input.failure },
      level: { failure: input.failure },
      rows: null,
    }
  }
  const snapshot = (part: Part | undefined) => ({
    insights: LIVE_INSIGHTS,
    builtAt: 0,
    timezone: "UTC",
    currency,
    ...part,
  })
  return {
    currency,
    accountCount: input.accountCount ?? 1,
    ads: {
      snapshot: { rows: [], ...snapshot(input.ads) },
      ...(input.staleFailure ? { staleFailure: input.staleFailure } : {}),
    },
    level: { snapshot: snapshot(input.level) },
    rows: [{ id: `row-${currency}`, currency }],
  }
}

const read = (
  input: {
    network?: "meta" | "google" | "tiktok" | "zalo" | "line" | "telegram"
    level?: "ad" | "adSet" | "campaign"
    isNarrowed?: boolean
    adAccountId?: string
  } = {},
) =>
  readNetworkData({
    workspaceId: "1",
    days,
    network: input.network,
    level: input.level ?? "ad",
    isNarrowed: input.isNarrowed ?? false,
    timezone: "Asia/Ho_Chi_Minh",
    ...(input.adAccountId === undefined
      ? {}
      : { adAccountId: input.adAccountId }),
  })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readMetaNetworkLevel.mockResolvedValue({
    sources: sourcesOf(),
    groups: [groupOf({})],
  })
  mocks.readGoogleNetworkLevel.mockResolvedValue({
    failure: { state: "notConnected" },
  })
  mocks.readTiktokNetworkLevel.mockResolvedValue({
    failure: { state: "notConnected" },
  })
  mocks.listTrackingLinks.mockResolvedValue([])
  mocks.listCostEntries.mockResolvedValue([])
})

/** Google's level read (`readGoogleNetworkLevel`), served. */
const googleLevel = (overrides: Record<string, unknown> = {}) => ({
  rows: [{ id: "g-row" }],
  adAccount: { id: "123", name: null, currency: "EUR", timezone: "UTC" },
  reach: "read",
  performanceMaxCampaignIds: [],
  dataAsOf: 5000,
  ...overrides,
})

describe("readNetworkData", () => {
  test("reads only the asked Meta ad account, and without one sends no account at all", async () => {
    await read({ network: "meta", adAccountId: "act_2" })
    await read({ network: "meta" })

    expect(mocks.readMetaNetworkLevel.mock.calls[0]?.[0]).toMatchObject({
      adAccountId: "act_2",
    })
    expect(mocks.readMetaNetworkLevel.mock.calls[1]?.[0]).not.toHaveProperty(
      "adAccountId",
    )
  })

  test("carries the reporting sources the one Meta read resolved, so a caller never resolves them again", async () => {
    const sources = sourcesOf(["connected", "reconnectRequired"])
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources,
      groups: [groupOf({})],
    })

    const data = await read({ network: "meta", adAccountId: "act_1" })

    expect(data.metaSources).toBe(sources)
    expect(mocks.readMetaNetworkLevel).toHaveBeenCalledTimes(1)
  })

  test("has no sources when Meta was not read or its read failed", async () => {
    expect((await read({ network: "google" })).metaSources).toBeUndefined()

    mocks.readMetaNetworkLevel.mockResolvedValue({
      failure: { state: "notConnected" },
    })
    expect((await read({ network: "meta" })).metaSources).toBeUndefined()
  })

  test("reads Meta, Google and TikTok at the level over the whole days", async () => {
    const data = await read({ level: "campaign" })

    expect(mocks.readMetaNetworkLevel).toHaveBeenCalledWith({
      workspaceId: "1",
      from: "2026-12-01",
      to: "2026-12-02",
      level: "campaign",
      withLevelInsights: true,
    })
    expect(mocks.readGoogleNetworkLevel).toHaveBeenCalledWith({
      workspaceId: "1",
      from: "2026-12-01",
      to: "2026-12-02",
      level: "campaign",
    })
    expect(data.coverage.map((entry) => [entry.network, entry.state])).toEqual([
      ["meta", "connected"],
      ["google", "notConnected"],
      ["tiktok", "notConnected"],
    ])
    expect(mocks.readTiktokNetworkLevel).toHaveBeenCalledWith({
      workspaceId: "1",
      from: "2026-12-01",
      to: "2026-12-02",
      level: "campaign",
    })
    expect(data.coverage[0]).toMatchObject({
      dataLevel: "campaign",
      metricBasis: "native",
      isStale: false,
    })
  })

  /** TikTok's level read (`readTiktokNetworkLevel`), served. */
  const tiktokLevel = (overrides: Record<string, unknown> = {}) => ({
    rows: [{ id: "t-row" }],
    adRefs: [
      { id: "v2", clickedIds: ["v2", "c1"], campaignId: "tc", adSetId: "tg" },
    ],
    timezone: "Asia/Ho_Chi_Minh",
    readInParts: false,
    failedAdvertisers: [],
    dataAsOf: 7000,
    ...overrides,
  })

  test("TikTok: its rows, ad refs and coverage; GMV Max is always noted", async () => {
    mocks.readTiktokNetworkLevel.mockResolvedValue(tiktokLevel())

    const data = await read({ network: "tiktok", level: "adSet" })

    expect(mocks.readMetaNetworkLevel).not.toHaveBeenCalled()
    expect(data.tiktokRows).toEqual([{ id: "t-row" }])
    expect(data.tiktokAds).toEqual([])
    expect(data.tiktokAdRefs).toEqual(tiktokLevel().adRefs)
    expect(data.coverage).toEqual([
      {
        network: "tiktok",
        state: "connected",
        dataLevel: "adSet",
        metricBasis: "native",
        timezone: "Asia/Ho_Chi_Minh",
        dataAsOf: new Date(7000).toISOString(),
        isStale: false,
        gmvMaxNotIncluded: true,
      },
    ])
  })

  test("TikTok over 365 days has no reach; a failed advertiser makes it partial; narrowed parents sum ads", async () => {
    mocks.readTiktokNetworkLevel.mockImplementation(
      (input: { level: string }) =>
        Promise.resolve(
          tiktokLevel({
            rows: [{ id: `t-${input.level}` }],
            readInParts: true,
            failedAdvertisers: [
              {
                advertiserId: "701",
                failure: {
                  state: "unavailable",
                  reason: "accountThrottled",
                  retryAfterSeconds: 300,
                },
              },
            ],
          }),
        ),
    )

    const data = await read({
      network: "tiktok",
      level: "campaign",
      isNarrowed: true,
    })

    expect(data.tiktokRows).toEqual([{ id: "t-campaign" }])
    expect(data.tiktokAds).toEqual([{ id: "t-ad" }])
    expect(data.coverage[0]).toMatchObject({
      network: "tiktok",
      state: "partial",
      reason: "accountThrottled",
      excludedAccountCount: 1,
      dataLevel: "ad",
      metricBasis: "summedAds",
      reachNotRead: "readInParts",
      gmvMaxNotIncluded: true,
    })
  })

  test("TikTok failing leaves only its own numbers out", async () => {
    mocks.readTiktokNetworkLevel.mockResolvedValue({
      failure: { state: "reconnectRequired" },
    })

    const data = await read({ network: "tiktok" })

    expect(data.tiktokRows).toEqual([])
    expect(data.coverage[0]).toMatchObject({
      network: "tiktok",
      state: "unavailable",
      reason: "reconnectRequired",
    })
  })

  test("narrowed, Meta's and Google's parent rows are summed from their ads", async () => {
    mocks.readGoogleNetworkLevel.mockImplementation(
      (input: { level: string }) =>
        Promise.resolve(googleLevel({ rows: [{ id: `g-${input.level}` }] })),
    )

    const campaign = await read({ level: "campaign", isNarrowed: true })
    expect(campaign.coverage[0]).toMatchObject({
      dataLevel: "ad",
      metricBasis: "summedAds",
    })
    expect(campaign.coverage[1]).toMatchObject({
      network: "google",
      state: "connected",
      dataLevel: "ad",
      metricBasis: "summedAds",
    })
    expect(campaign.googleRows).toEqual([{ id: "g-campaign" }])
    expect(campaign.googleAds).toEqual([{ id: "g-ad" }])

    expect(mocks.readMetaNetworkLevel).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: "campaign", withLevelInsights: false }),
    )

    const ad = await read({ level: "ad", isNarrowed: true })
    expect(ad.coverage[0]).toMatchObject({
      dataLevel: "ad",
      metricBasis: "native",
    })
  })

  test("Google at the ad group level: its rows, native numbers and its notes in the coverage", async () => {
    mocks.readGoogleNetworkLevel.mockResolvedValue(
      googleLevel({
        performanceMaxCampaignIds: ["pmax"],
        staleFailure: {
          state: "unavailable",
          reason: "appThrottled",
          retryAfterSeconds: 120,
        },
      }),
    )

    const data = await read({ level: "adSet", network: "google" })

    expect(mocks.readGoogleNetworkLevel).toHaveBeenCalledWith(
      expect.objectContaining({ level: "adSet" }),
    )
    expect(mocks.readMetaNetworkLevel).not.toHaveBeenCalled()
    expect(data.googleRows).toEqual([{ id: "g-row" }])
    expect(data.coverage).toEqual([
      {
        network: "google",
        state: "connected",
        dataLevel: "adSet",
        metricBasis: "native",
        timezone: "UTC",
        dataAsOf: new Date(5000).toISOString(),
        isStale: true,
        retryAfterSeconds: 120,
        performanceMaxCampaignIds: ["pmax"],
      },
    ])
  })

  test("Google's reach over 92 days is said in the coverage", async () => {
    mocks.readGoogleNetworkLevel.mockResolvedValue(
      googleLevel({ reach: "rangeTooLong" }),
    )

    const data = await read({ level: "campaign", network: "google" })

    expect(data.coverage[0]).toMatchObject({ reachNotRead: "rangeTooLong" })
  })

  test("keeps every ad of the ad snapshots (parents and delivery) and the level's rows, each in its group's currency", async () => {
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [
        groupOf({
          ads: {
            rows: [adRow("usd-ad", "page-1", { id: "cr-1", name: "Summer" })],
            builtAt: 2000,
          },
          level: { builtAt: 3000 },
        }),
        groupOf({
          currency: "VND",
          ads: { rows: [adRow("vnd-ad")], builtAt: 1000 },
        }),
      ],
    })

    const data = await read({ network: "meta" })

    expect(data.metaAds.map((ad) => [ad.adId, ad.currency])).toEqual([
      ["usd-ad", "USD"],
      ["vnd-ad", "VND"],
    ])
    expect(data.metaAds[0]).toMatchObject({
      campaignId: "c1",
      adSetId: "s1",
      pageId: "page-1",
      creativeId: "cr-1",
      creativeName: "Summer",
      metrics: METRICS,
    })
    expect(data.metaAds[1]?.pageId).toBeNull()
    expect(data.metaAds[1]).toMatchObject({
      creativeId: null,
      creativeName: null,
    })
    expect(data.metaAds[0]?.metrics).not.toHaveProperty("conversations")
    expect(data.metaRows.map((row) => row.id)).toEqual(["row-USD", "row-VND"])
    expect(data.coverage[0]).toMatchObject({
      state: "connected",
      dataAsOf: new Date(0).toISOString(),
    })
  })

  test("says where Meta's ad numbers came from: stored days, delayed, merged across currency groups; campaign and ad set rows are the network's own numbers", async () => {
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [
        groupOf({
          ads: { rows: [adRow("usd-ad")], insights: STORED_INSIGHTS },
        }),
        groupOf({ currency: "VND", ads: { rows: [adRow("vnd-ad")] } }),
      ],
    })

    const ads = await read({ network: "meta", level: "ad" })
    expect(ads.coverage[0]).toMatchObject({
      insights: {
        coverage: "partial",
        delivery: { source: "mixed", dataAsOf: 9000 },
        isDelayed: true,
        reach: { source: "unavailable" },
      },
    })

    const campaigns = await read({ network: "meta", level: "campaign" })
    expect(campaigns.coverage[0]).toMatchObject({
      insights: {
        coverage: "none",
        delivery: { source: "live", dataAsOf: null },
        isDelayed: false,
      },
    })

    // Narrowed, campaigns are summed from the ads: the ads' provenance applies.
    const summed = await read({
      network: "meta",
      level: "campaign",
      isNarrowed: true,
    })
    expect(summed.coverage[0]).toMatchObject({
      insights: { coverage: "partial" },
    })
  })

  test("a stale part or a throwing network is that network's state, never an error", async () => {
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [
        groupOf({
          staleFailure: {
            state: "unavailable",
            reason: "appThrottled",
            retryAfterSeconds: 60,
          },
        }),
      ],
    })
    mocks.readGoogleNetworkLevel.mockRejectedValue(new Error("boom"))

    const data = await read()

    expect(data.coverage[0]).toMatchObject({
      state: "connected",
      isStale: true,
      retryAfterSeconds: 60,
    })
    expect(data.coverage[1]).toMatchObject({
      network: "google",
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })

  test("a range Meta no longer keeps is `rangeTooOld` for Meta only; a reconnect failure is the reason", async () => {
    mocks.readMetaNetworkLevel.mockRejectedValue(
      new ConversionsRequestError("rangeTooOld"),
    )
    const old = await read({ network: "meta" })
    expect(old.coverage).toEqual([
      expect.objectContaining({ state: "unavailable", reason: "rangeTooOld" }),
    ])
    expect(old.metaAds).toEqual([])

    mocks.readMetaNetworkLevel.mockResolvedValue({
      failure: { state: "reconnectRequired" },
    })
    expect((await read({ network: "meta" })).coverage[0]).toMatchObject({
      state: "unavailable",
      reason: "reconnectRequired",
    })
  })

  test("an account left out of either snapshot counts once; a failed group leaves only its accounts out", async () => {
    const excluded = [
      { id: "act_1", included: true },
      { id: "act_2", included: false, reason: "accountThrottled" },
    ]
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [
        groupOf({
          ads: { adAccounts: excluded, rows: [adRow("a1")] },
          level: { adAccounts: excluded },
        }),
        groupOf({
          currency: "EUR",
          accountCount: 3,
          failure: { state: "reconnectRequired" },
        }),
      ],
    })

    const data = await read({ network: "meta" })

    expect(data.metaAds.map((ad) => ad.adId)).toEqual(["a1"])
    expect(data.coverage[0]).toMatchObject({
      state: "partial",
      reason: "reconnectRequired",
      excludedAccountCount: 4,
    })
  })

  test("an incomplete account list, or an expired connection that may hold others, is partial with no known count", async () => {
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [groupOf({ level: { accountsComplete: false } })],
    })
    expect((await read({ network: "meta" })).coverage[0]).toMatchObject({
      state: "partial",
      reason: "providerUnavailable",
      excludedAccountCount: 0,
    })

    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(["connected", "reconnectRequired"]),
      groups: [groupOf({})],
    })
    expect((await read({ network: "meta" })).coverage[0]).toMatchObject({
      state: "partial",
      reason: "reconnectRequired",
      excludedAccountCount: 0,
    })
  })

  test("every group failing is the first group's failure", async () => {
    mocks.readMetaNetworkLevel.mockResolvedValue({
      sources: sourcesOf(),
      groups: [
        groupOf({ failure: { state: "tooLarge", reason: "tooManyAds" } }),
      ],
    })

    const data = await read({ network: "meta" })

    expect(data.metaRows).toEqual([])
    expect(data.coverage[0]).toMatchObject({
      state: "unavailable",
      reason: "tooManyAds",
    })
  })
})

describe("readNetworkData tracking links", () => {
  const link = (id: string, network: string, name: string) => ({
    id,
    workspaceId: "1",
    inboxId: "9",
    network,
    name,
    campaignName: null,
    createdById: null,
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: new Date("2026-11-01T00:00:00Z"),
  })

  test("a link is an ad row of its network with the cost of the report's days; a network with a link is covered", async () => {
    mocks.listTrackingLinks.mockResolvedValue([
      link("7", "zalo", "Banner Zalo"),
      link("8", "line", "Khuyen mai LINE"),
    ])
    // 700.000 đ over 7 days (2026-11-28 to 2026-12-04): the report's 2 days are 200.000 đ.
    mocks.listCostEntries.mockResolvedValue([
      {
        id: "1",
        trackingLinkId: "7",
        fromDate: "2026-11-28",
        toDate: "2026-12-04",
        amountMinor: 700_000n,
        currency: "VND",
      },
    ])

    const data = await read({ level: "ad" })

    expect(mocks.listCostEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        trackingLinkIds: ["7", "8"],
        firstDay: "2026-12-01",
        lastDay: "2026-12-02",
      }),
    )
    expect(
      data.trackingLinkRows.map((row) => [
        row.network,
        row.id,
        row.name,
        row.hadDelivery,
        row.currency,
        row.metrics.spend,
      ]),
    ).toEqual([
      ["zalo", "at:7", "Banner Zalo", true, "VND", 200_000],
      ["line", "at:8", "Khuyen mai LINE", false, "", 0],
    ])
    expect(
      data.coverage
        .filter((entry) => ["zalo", "line", "telegram"].includes(entry.network))
        .map((entry) => [entry.network, entry.state, entry.timezone]),
    ).toEqual([
      ["zalo", "connected", "Asia/Ho_Chi_Minh"],
      ["line", "connected", "Asia/Ho_Chi_Minh"],
    ])
  })

  test("only the network asked for is read; above the ad level a link has no row", async () => {
    mocks.listTrackingLinks.mockResolvedValue([
      link("7", "zalo", "Banner Zalo"),
      link("8", "telegram", "Kenh Telegram"),
    ])

    const data = await read({ network: "telegram", level: "campaign" })

    expect(mocks.readMetaNetworkLevel).not.toHaveBeenCalled()
    expect(data.trackingLinkRows).toEqual([])
    expect(data.coverage).toEqual([
      expect.objectContaining({
        network: "telegram",
        state: "connected",
        dataLevel: null,
        metricBasis: null,
      }),
    ])
  })
})

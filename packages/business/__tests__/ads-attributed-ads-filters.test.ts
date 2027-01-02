import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { statusOfEffectiveStatus } from "../src/ads-analytics/ad-performance-report-query"
import type { NetworkMetrics } from "../src/ads-analytics/ad-performance-report-schema"
import type { GoogleNetworkRow } from "../src/ads-analytics/google-network-adapter"
import type { AdsNetworkRow } from "../src/ads-analytics/network-adapter"
import type { TiktokNetworkRow } from "../src/ads-analytics/tiktok-network-rows"
import type {
  MetaAd,
  NetworkData,
} from "../src/ads-attribution/attributed-ads-network"
import { statusGroupOfRow } from "../src/ads-attribution/attributed-ads-rows"
import {
  type AttributedAdsRow,
  adsAttributedAdsQuerySchema,
  adsAttributedAdsSchema,
} from "../src/ads-attribution/attributed-ads-schema"
import { factRetentionCutoff } from "../src/ads-attribution/constants"
import { countedStartOf } from "../src/ads-attribution/report-scope"
import { adsTimeReportSchema } from "../src/ads-attribution/time-report-schema"

const mocks = vi.hoisted(() => ({
  countConversations: vi.fn(),
  countOrders: vi.fn(),
  countPhonesByRow: vi.fn(),
  countDistinctPhones: vi.fn(),
  getSetting: vi.fn(),
  findSettings: vi.fn(),
  listTimezones: vi.fn(),
  listInboxes: vi.fn(),
  listChannelInboxes: vi.fn(),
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
  instanceSettingRepository: { get: mocks.getSetting },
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
  inboxRepository: {
    listIdentitiesByIds: mocks.listInboxes,
    listIdentitiesByChannel: mocks.listChannelInboxes,
  },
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

const { getAdsAttributedAds } = await import(
  "../src/ads-attribution/attributed-ads"
)

const COUNTED_SINCE_KEY = "adsAttribution.countedSince"
const ORDERS_COUNTED_SINCE_KEY = "adsAttribution.ordersCountedSince"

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

/** A network row of any network and level (a Meta ad by default), as the adapters return it. */
const networkRow = (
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
  adSetId: "s1",
  adSetName: "Ad set",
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

/** A Meta ad as the ad snapshot lists it, with the Page that runs it. */
const metaAdOf = (
  adId: string,
  overrides: Partial<Omit<MetaAd, "adId" | "metrics">> & {
    metrics?: Partial<NetworkMetrics>
  } = {},
): MetaAd => ({
  adId,
  adAccountId: "act_1",
  campaignId: "mc1",
  campaignName: "Meta campaign",
  adSetId: "s1",
  adSetName: "Ad set",
  pageId: "page1",
  creativeId: null,
  creativeName: null,
  status: "active",
  hadDelivery: true,
  currency: "USD",
  ...overrides,
  metrics: metrics(overrides.metrics),
})

/** The network data of a Meta account whose ads are `ads` (their ad-level rows by default). */
const network = (
  overrides: Partial<NetworkData> & { ads?: MetaAd[] } = {},
): NetworkData => {
  const { ads = [], ...rest } = overrides
  return {
    metaAds: ads,
    metaRows: ads.map((ad) =>
      networkRow({
        id: ad.adId,
        campaignId: ad.campaignId,
        adSetId: ad.adSetId,
        status: ad.status,
        hadDelivery: ad.hadDelivery,
        metrics: ad.metrics,
      }),
    ),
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

const fact = (
  adKey: string | null,
  overrides: { network?: "meta" | "google"; campaignId?: string | null } = {},
) => ({ network: "meta", adKey, campaignId: null, ...overrides })

const request = {
  workspaceId: "1",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-03T00:00:00Z",
}

const inboxOf = (id: string, channel: string, sourceId: string) => ({
  id,
  name: `Inbox ${id}`,
  channel,
  status: "connected",
  sourceId,
})

const markers = (counted: { since?: string; orders?: string }) => {
  const byKey: Record<string, string | undefined> = {
    [COUNTED_SINCE_KEY]: counted.since,
    [ORDERS_COUNTED_SINCE_KEY]: counted.orders,
  }
  mocks.getSetting.mockImplementation((key: string) =>
    Promise.resolve(byKey[key]),
  )
}

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listTimezones.mockResolvedValue([{ id: "1", timezone: "UTC" }])
  markers({
    since: "2026-11-01T00:00:00.000Z",
    orders: "2026-11-01T00:00:00.000Z",
  })
  mocks.findSettings.mockResolvedValue(null)
  mocks.countConversations.mockResolvedValue([])
  mocks.countOrders.mockResolvedValue([])
  mocks.countPhonesByRow.mockResolvedValue([])
  mocks.countDistinctPhones.mockResolvedValue(0)
  mocks.listInboxes.mockResolvedValue([])
  mocks.listChannelInboxes.mockResolvedValue([])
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

describe("statusGroupOfRow", () => {
  const entity = (
    patch: Partial<NonNullable<AttributedAdsRow["entityStatus"]>>,
  ) => ({
    status: null,
    configuredStatus: null,
    effectiveStatus: null,
    ...patch,
  })

  test.each([
    ["active", "on"],
    ["inReview", "on"],
    ["rejected", "on"],
    ["withIssues", "on"],
    ["paused", "off"],
    ["archived", "off"],
    ["deleted", "deleted"],
    ["unknown", null],
  ] as const)("Meta %s is %s", (status, group) => {
    expect(
      statusGroupOfRow({
        network: "meta",
        entityStatus: entity({ status }),
      }),
    ).toBe(group)
  })

  test("Meta's campaign- and ad-set-paused delivery statuses are paused (effective state), so the ad is off", () => {
    for (const effective of ["CAMPAIGN_PAUSED", "ADSET_PAUSED", "PAUSED"]) {
      expect(
        statusGroupOfRow({
          network: "meta",
          entityStatus: entity({ status: statusOfEffectiveStatus(effective) }),
        }),
      ).toBe("off")
    }
  })

  test.each([
    ["ENABLED", "on"],
    ["PAUSED", "off"],
    ["REMOVED", "deleted"],
    ["UNSPECIFIED", null],
    [null, null],
  ] as const)("Google %s is %s", (configuredStatus, group) => {
    expect(
      statusGroupOfRow({
        network: "google",
        entityStatus: entity({ configuredStatus }),
      }),
    ).toBe(group)
  })

  test.each([
    ["ENABLE", "on"],
    ["DISABLE", "off"],
    ["DELETE", "deleted"],
    ["SOMETHING_NEW", null],
    [null, null],
  ] as const)("TikTok %s is %s", (configuredStatus, group) => {
    expect(
      statusGroupOfRow({
        network: "tiktok",
        entityStatus: entity({ configuredStatus }),
      }),
    ).toBe(group)
  })

  test("a tracking link is on, with or without a status; no entity status or network is unknown", () => {
    for (const linkNetwork of ["zalo", "line", "telegram"] as const) {
      expect(
        statusGroupOfRow({ network: linkNetwork, entityStatus: null }),
      ).toBe("on")
    }
    expect(statusGroupOfRow({ network: "meta", entityStatus: null })).toBeNull()
    expect(
      statusGroupOfRow({ network: null, entityStatus: entity({}) }),
    ).toBeNull()
  })
})

describe("entityStatus of a narrowed parent with no ad to sum", () => {
  const campaignRow = (status: "active" | "paused") =>
    networkRow({
      id: "mc1",
      level: "campaign",
      name: "Campaign",
      adSetId: null,
      status,
      configuredStatus: status === "active" ? "ACTIVE" : "PAUSED",
      effectiveStatus: status === "active" ? "ACTIVE" : "PAUSED",
      metrics: { spend: 500, impressions: 50_000 },
    })

  test.each([
    ["an ad-less fact", []],
    ["child ads that could not be read", [metaAdOf("other", { pageId: null })]],
  ] as const)("%s keeps the parent's state while its numbers stay unknown (never 0)", async (_name, ads) => {
    mocks.readNetworkData.mockResolvedValue(
      network({ ads: [...ads], metaRows: [campaignRow("paused")] }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact(null, { campaignId: "mc1" }), count: 2 },
    ])

    const report = await ready({ level: "campaign", channel: "zalo" })

    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({
      key: "meta:mc1",
      conversations: 2,
      networkData: null,
      entityStatus: {
        status: "paused",
        configuredStatus: "PAUSED",
        effectiveStatus: "PAUSED",
      },
    })
    // The output schema accepts it, and nothing turns the missing spend into 0.
    expect(adsAttributedAdsSchema.safeParse(report).success).toBe(true)
    expect(report.totals.networkByCurrency).toEqual([])
    expect(report.statusCounts).toEqual({
      on: 0,
      off: 1,
      deleted: 0,
      unknown: 0,
    })
    expect(
      (await ready({ level: "campaign", channel: "zalo", status: "off" })).rows,
    ).toHaveLength(1)
    expect(
      (await ready({ level: "campaign", channel: "zalo", status: "on" })).rows,
    ).toHaveLength(0)
  })

  test("a native parent that is on is on", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({ metaRows: [campaignRow("active")] }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact(null, { campaignId: "mc1" }), count: 1 },
    ])

    const report = await ready({
      level: "campaign",
      channel: "zalo",
      status: "on",
    })

    expect(report.rows.map((row) => row.key)).toEqual(["meta:mc1"])
    expect(report.rows[0]?.networkData).toBeNull()
  })
})

describe("the status filter and statusCounts", () => {
  const googleAd = (
    id: string,
    configuredStatus: string,
  ): GoogleNetworkRow => ({
    ...networkRow({
      id,
      network: "google",
      adAccountId: "1234567890",
      campaignId: "g1",
      adSetId: "ag",
      configuredStatus,
      effectiveStatus: null,
      status: "unknown",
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
    },
  })
  const tiktokAd = (id: string, configuredStatus: string): TiktokNetworkRow =>
    ({
      ...networkRow({
        id,
        network: "tiktok",
        adAccountId: "adv1",
        campaignId: "t1",
        adSetId: "tg",
        configuredStatus,
        effectiveStatus: null,
        status: "unknown",
      }),
      tiktok: {},
    }) as unknown as TiktokNetworkRow

  const statuses = (overrides: {
    status?: AdsNetworkRow["status"]
    id: string
  }): AdsNetworkRow => networkRow({ ...overrides })

  beforeEach(() => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        metaRows: [
          statuses({ id: "on", status: "active" }),
          statuses({ id: "issue", status: "withIssues" }),
          statuses({ id: "off", status: "paused" }),
          statuses({ id: "arch", status: "archived" }),
          statuses({ id: "del", status: "deleted" }),
        ],
        googleRows: [googleAd("g-on", "ENABLED"), googleAd("g-off", "PAUSED")],
        tiktokRows: [tiktokAd("t-del", "DELETE")],
        trackingLinkRows: [
          networkRow({
            id: "at:1",
            network: "zalo",
            adAccountId: "",
            configuredStatus: null,
            effectiveStatus: null,
            status: "unknown",
          }),
        ],
      }),
    )
    // A row of our numbers only: its state is not known.
    mocks.countConversations.mockResolvedValue([{ ...fact("ghost"), count: 1 }])
  })

  const keysOf = async (status?: string) =>
    (await ready({ status, sortBy: "name", sortDirection: "asc" })).rows
      .map((row) => row.key)
      .sort()

  test("each choice keeps its group; an omitted status is all", async () => {
    const everything = [
      "google:g-off",
      "google:g-on",
      "meta:arch",
      "meta:del",
      "meta:ghost",
      "meta:issue",
      "meta:off",
      "meta:on",
      "tiktok:t-del",
      "zalo:at:1",
    ]
    expect(await keysOf()).toEqual(everything)
    expect(await keysOf("all")).toEqual(everything)
    expect(await keysOf("on")).toEqual([
      "google:g-on",
      "meta:issue",
      "meta:on",
      "zalo:at:1",
    ])
    expect(await keysOf("off")).toEqual([
      "google:g-off",
      "meta:arch",
      "meta:off",
    ])
    expect(await keysOf("deleted")).toEqual(["meta:del", "tiktok:t-del"])
    // Unknown rows are only in allButDeleted and all.
    expect(await keysOf("allButDeleted")).toEqual(
      everything.filter((key) => !["meta:del", "tiktok:t-del"].includes(key)),
    )
  })

  test("a tracking link row has no entityStatus, yet the status filter still counts it as on", async () => {
    const { rows } = await ready()
    expect(rows.find((row) => row.key === "zalo:at:1")?.entityStatus).toBeNull()
    expect(
      rows.find((row) => row.key === "meta:on")?.entityStatus,
    ).not.toBeNull()
  })

  test("the counts ignore status, respect every other filter; total count and totals follow status", async () => {
    const all = await ready()
    expect(all.statusCounts).toEqual({ on: 4, off: 3, deleted: 2, unknown: 1 })

    const off = await ready({ status: "off" })
    expect(off.statusCounts).toEqual(all.statusCounts)
    expect(off.totalCount).toBe(3)
    // Spend of the three rows listed (Meta and Google, USD), not of the others.
    expect(off.totals.networkByCurrency).toMatchObject([{ spend: 30 }])

    const searched = await ready({ status: "on", search: "arch" })
    expect(searched.statusCounts).toEqual({
      on: 0,
      off: 1,
      deleted: 0,
      unknown: 0,
    })

    const withConversations = await ready({ withConversationsOnly: true })
    expect(withConversations.statusCounts).toEqual({
      on: 0,
      off: 0,
      deleted: 0,
      unknown: 1,
    })
  })

  test("the distinct phone recount names only the rows the status keeps", async () => {
    mocks.countDistinctPhones.mockResolvedValue(3)

    const report = await ready({
      status: "deleted",
      phoneCountMode: "perContact",
    })

    expect(report.totals.phones).toBe(3)
    const { rows } = mocks.countDistinctPhones.mock.calls[0]?.[0] as {
      rows: { adKey: string }[]
    }
    expect(rows.map((row) => row.adKey).sort()).toEqual(["del", "t-del"])
  })
})

describe("Messenger inbox filter is that inbox's Page", () => {
  const twoPages = () =>
    network({
      ads: [
        metaAdOf("p1-quiet", { pageId: "page1", metrics: { spend: 5 } }),
        metaAdOf("p1-facts", { pageId: "page1", metrics: { spend: 7 } }),
        metaAdOf("p2-sibling", { pageId: "page2", metrics: { spend: 100 } }),
        metaAdOf("unknown-page", { pageId: null, metrics: { spend: 200 } }),
        metaAdOf("other-facts", { pageId: "page2", metrics: { spend: 9 } }),
      ],
    })

  beforeEach(() => {
    mocks.listInboxes.mockResolvedValue([inboxOf("5", "messenger", "page1")])
    mocks.readNetworkData.mockResolvedValue(twoPages())
    mocks.countConversations.mockResolvedValue([
      { ...fact("p1-facts"), count: 3 },
      { ...fact("other-facts"), count: 1 },
    ])
  })

  test("lists the ads the Page runs without facts, ads with facts, and nothing else; our numbers stay facts in the inbox", async () => {
    const report = await ready({ inboxIds: ["5"], sortBy: "name" })

    expect(
      report.rows.map((row) => [row.key, row.conversations]).sort(),
    ).toEqual([
      ["meta:other-facts", 1],
      ["meta:p1-facts", 3],
      ["meta:p1-quiet", 0],
    ])
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({ inboxIds: ["5"] }),
    )
    // One read of the inbox rows: the assert and the identities share it.
    expect(mocks.listInboxes).toHaveBeenCalledTimes(1)
    expect(mocks.listChannelInboxes).not.toHaveBeenCalled()
  })

  test("without a narrowing every ad is listed as before", async () => {
    const report = await ready()
    expect(report.totalCount).toBe(5)
    expect(mocks.listInboxes).not.toHaveBeenCalled()
  })

  describe("a Page's old ads follow the listing rule of every other row", () => {
    beforeEach(() => {
      mocks.countConversations.mockResolvedValue([])
    })

    const retired = () =>
      network({
        ads: [
          metaAdOf("arch-idle", {
            status: "archived",
            hadDelivery: false,
            campaignId: "old",
            adSetId: "old-set",
          }),
          metaAdOf("del-idle", {
            status: "deleted",
            hadDelivery: false,
            campaignId: "old",
            adSetId: "old-set",
          }),
          metaAdOf("live", { campaignId: "now", adSetId: "now-set" }),
        ],
        metaRows: [],
      })

    test("(a) an archived or deleted Page ad with no delivery is not listed at ad level", async () => {
      mocks.readNetworkData.mockResolvedValue(
        network({ ads: retired().metaAds }),
      )

      const report = await ready({ inboxIds: ["5"] })

      expect(report.rows.map((row) => row.key)).toEqual(["meta:live"])
      expect(report.statusCounts).toEqual({
        on: 1,
        off: 0,
        deleted: 0,
        unknown: 0,
      })
    })

    test("(b) such an ad does not seed a campaign or ad set row", async () => {
      mocks.readNetworkData.mockResolvedValue(retired())

      for (const level of ["campaign", "adSet"] as const) {
        const report = await ready({ inboxIds: ["5"], level })
        expect(report.rows.map((row) => row.key)).toEqual([
          level === "campaign" ? "meta:now" : "meta:now-set",
        ])
      }
    })

    test("(c) an archived Page ad that delivered is listed and summed", async () => {
      mocks.readNetworkData.mockResolvedValue(
        network({
          ads: [
            metaAdOf("arch-spent", {
              status: "archived",
              hadDelivery: true,
              metrics: { spend: 8 },
            }),
          ],
        }),
      )

      const ads = await ready({ inboxIds: ["5"] })
      expect(ads.rows.map((row) => row.key)).toEqual(["meta:arch-spent"])
      const campaigns = await ready({ inboxIds: ["5"], level: "campaign" })
      expect(campaigns.rows[0]?.networkData).toMatchObject({ spend: 8 })
    })

    test("(d) an ad with facts in the inbox stays listed whatever its state", async () => {
      mocks.readNetworkData.mockResolvedValue(retired())
      mocks.countConversations.mockResolvedValue([
        { ...fact("arch-idle"), count: 1 },
      ])

      const report = await ready({ inboxIds: ["5"] })

      expect(report.rows.map((row) => row.key).sort()).toEqual([
        "meta:arch-idle",
        "meta:live",
      ])
    })
  })

  test("a campaign is seeded from its Page ads when the network lists none; the sibling Page's ads are not summed", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAdOf("p1-quiet", {
            pageId: "page1",
            campaignId: "seeded",
            metrics: { spend: 5, impressions: 500, clicks: 5, reach: 400 },
          }),
          metaAdOf("p1-facts", {
            pageId: "page1",
            campaignId: "seeded",
            metrics: { spend: 7, impressions: 700, clicks: 7, reach: 600 },
          }),
          metaAdOf("p2-sibling", {
            pageId: "page2",
            campaignId: "seeded",
            metrics: { spend: 100, impressions: 9000, clicks: 90, reach: 900 },
          }),
        ],
        // The native read names no campaign at all.
        metaRows: [],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact("p1-facts"), count: 3 },
    ])

    const report = await ready({ inboxIds: ["5"], level: "campaign" })

    expect(report.rows.map((row) => row.key)).toEqual(["meta:seeded"])
    expect(report.rows[0]).toMatchObject({
      conversations: 3,
      entityStatus: null,
      networkData: {
        spend: 12,
        impressions: 1200,
        clicks: 12,
        ctr: 1,
        cpc: 1,
        reach: null,
        frequency: null,
      },
    })
    expect(adsAttributedAdsSchema.safeParse(report).success).toBe(true)
  })

  test("an ad set sums its Page ads the same way; mixed-Page siblings are not added", async () => {
    mocks.readNetworkData.mockResolvedValue(twoPages())
    mocks.countConversations.mockResolvedValue([])

    const report = await ready({ inboxIds: ["5"], level: "adSet" })

    expect(report.rows.map((row) => row.key)).toEqual(["meta:s1"])
    expect(report.rows[0]?.networkData).toMatchObject({ spend: 12 })
  })

  test("Instagram and WhatsApp inboxes are facts-only: an ad whose Page id equals their source id is not listed", async () => {
    for (const channel of ["instagram", "whatsapp"]) {
      mocks.listInboxes.mockResolvedValue([inboxOf("6", channel, "page1")])

      const report = await ready({ inboxIds: ["6"] })

      expect(report.rows.map((row) => row.key).sort()).toEqual([
        "meta:other-facts",
        "meta:p1-facts",
      ])
    }
  })

  test("a channel alone is every inbox of that channel in the workspace, read once; facts-only channels read none", async () => {
    mocks.listChannelInboxes.mockResolvedValue([
      inboxOf("5", "messenger", "page1"),
      inboxOf("7", "messenger", "page2"),
    ])

    const report = await ready({ channel: "messenger" })

    expect(mocks.listChannelInboxes).toHaveBeenCalledTimes(1)
    expect(mocks.listChannelInboxes).toHaveBeenCalledWith({
      workspaceId: "1",
      channel: "messenger",
    })
    expect(mocks.listInboxes).not.toHaveBeenCalled()
    expect(report.rows.map((row) => row.key).sort()).toEqual([
      "meta:other-facts",
      "meta:p1-facts",
      "meta:p1-quiet",
      "meta:p2-sibling",
    ])

    mocks.listChannelInboxes.mockClear()
    await ready({ channel: "instagram" })
    expect(mocks.listChannelInboxes).not.toHaveBeenCalled()
  })

  test("a channel with inboxIds: the inboxes must be of the channel (else 400); the Page ids are those inboxes' only", async () => {
    mocks.listInboxes.mockResolvedValue([inboxOf("5", "messenger", "page1")])

    const report = await ready({ inboxIds: ["5"], channel: "messenger" })

    expect(report.rows.map((row) => row.key)).toContain("meta:p1-quiet")
    expect(report.rows.map((row) => row.key)).not.toContain("meta:p2-sibling")
    expect(mocks.listChannelInboxes).not.toHaveBeenCalled()

    mocks.listInboxes.mockResolvedValue([inboxOf("6", "instagram", "page1")])
    await expect(
      getAdsAttributedAds({
        ...request,
        inboxIds: ["6"],
        channel: "messenger",
      }),
    ).rejects.toMatchObject({ key: "invalidInboxIds" })
    expect(mocks.readNetworkData).toHaveBeenCalledTimes(1)
  })

  test("a mix of a Messenger and an Instagram inbox lists the Messenger Page's ads only", async () => {
    mocks.listInboxes.mockResolvedValue([
      inboxOf("5", "messenger", "page1"),
      inboxOf("6", "instagram", "page2"),
    ])

    const report = await ready({ inboxIds: ["5", "6"] })

    expect(report.rows.map((row) => row.key)).not.toContain("meta:p2-sibling")
    expect(report.rows.map((row) => row.key)).toContain("meta:p1-quiet")
  })

  test("two inboxes of one Page list its ads once", async () => {
    mocks.listInboxes.mockResolvedValue([
      inboxOf("5", "messenger", "page1"),
      inboxOf("8", "messenger", "page1"),
    ])

    const report = await ready({ inboxIds: ["5", "8"] })

    const keys = report.rows.map((row) => row.key)
    expect(keys.filter((key) => key === "meta:p1-quiet")).toHaveLength(1)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test("an id that is not the workspace's is a 400 before anything is read", async () => {
    mocks.listInboxes.mockResolvedValue([inboxOf("5", "messenger", "page1")])

    await expect(
      getAdsAttributedAds({ ...request, inboxIds: ["5", "999"] }),
    ).rejects.toMatchObject({ key: "invalidInboxIds" })
    expect(mocks.readNetworkData).not.toHaveBeenCalled()
  })

  test("a deleted ad the lookup did not return has no Page: it is listed by its facts only, with an unknown state", async () => {
    mocks.readNetworkData.mockResolvedValue(
      network({ ads: [metaAdOf("p1-quiet")] }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact("omitted"), count: 2 },
    ])

    const report = await ready({ inboxIds: ["5"] })

    expect(report.rows.map((row) => row.key).sort()).toEqual([
      "meta:omitted",
      "meta:p1-quiet",
    ])
    expect(report.statusCounts).toEqual({
      on: 1,
      off: 0,
      deleted: 0,
      unknown: 1,
    })
    expect(
      (await ready({ inboxIds: ["5"], status: "allButDeleted" })).totalCount,
    ).toBe(2)
    expect(
      (await ready({ inboxIds: ["5"], status: "deleted" })).totalCount,
    ).toBe(0)

    // With no fact at all it is never Page-matched.
    mocks.countConversations.mockResolvedValue([])
    expect(
      (await ready({ inboxIds: ["5"] })).rows.map((row) => row.key),
    ).toEqual(["meta:p1-quiet"])
  })

  test.each([
    "perContact",
    "perAdClick",
  ] as const)("%s: the distinct phone recount gets the conversation scope and only the rows that Page, status and account keep", async (phoneCountMode) => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAdOf("a-on", { adAccountId: "act_1", pageId: "page1" }),
          metaAdOf("a-off", { adAccountId: "act_1", pageId: "page1" }),
          metaAdOf("b-on", { adAccountId: "act_2", pageId: "page1" }),
          metaAdOf("c-on", { adAccountId: "act_1", pageId: "page2" }),
        ],
        metaRows: [
          networkRow({ id: "a-on", adAccountId: "act_1" }),
          networkRow({ id: "a-off", adAccountId: "act_1", status: "paused" }),
          networkRow({ id: "b-on", adAccountId: "act_2" }),
          networkRow({ id: "c-on", adAccountId: "act_1" }),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact("a-on"), count: 1 },
      { ...fact("c-on"), count: 1 },
    ])
    mocks.countDistinctPhones.mockResolvedValue(2)
    markers({
      since: "2026-12-02T00:00:00.000Z",
      orders: "2026-11-01T00:00:00.000Z",
    })

    const report = await ready({
      inboxIds: ["5"],
      status: "on",
      adAccountId: "act_1",
      phoneCountMode,
    })

    expect(report.rows.map((row) => row.key).sort()).toEqual([
      "meta:a-on",
      "meta:c-on",
    ])
    const call = mocks.countDistinctPhones.mock.calls[0]?.[0] as {
      mode: string
      scope: { from: Date; inboxIds: string[] }
      rows: { adKey: string }[]
    }
    expect(call.mode).toBe(phoneCountMode)
    expect(call.scope.from).toEqual(new Date("2026-12-02T00:00:00.000Z"))
    expect(call.scope.inboxIds).toEqual(["5"])
    expect(call.rows.map((row) => row.adKey).sort()).toEqual(["a-on", "c-on"])
  })

  test("an empty match sends an empty row list, not the whole scope", async () => {
    mocks.countDistinctPhones.mockResolvedValue(0)

    await ready({
      inboxIds: ["5"],
      status: "deleted",
      phoneCountMode: "perContact",
    })

    expect(mocks.countDistinctPhones).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [] }),
    )
  })
})

describe("creative identity and filter", () => {
  beforeEach(() => {
    mocks.readNetworkData.mockResolvedValue(
      network({
        ads: [
          metaAdOf("a1", { creativeId: "cr-1", creativeName: "Summer" }),
          metaAdOf("a2", {
            creativeId: "cr-1",
            creativeName: "Summer",
            status: "paused",
            metrics: { spend: 5 },
          }),
          metaAdOf("a3", { creativeId: "cr-2", creativeName: "Winter" }),
          metaAdOf("a4"),
        ],
      }),
    )
    mocks.countConversations.mockResolvedValue([
      { ...fact("a1"), count: 2 },
      { ...fact("a2"), count: 3 },
      { ...fact("a3"), count: 7 },
    ])
  })

  test("an ad row carries its creative's id and name; an ad with none has null", async () => {
    const report = await ready({ perPage: 100 })

    const creativeOf = Object.fromEntries(
      report.rows.map((row) => [row.adKey, [row.creativeId, row.creativeName]]),
    )
    expect(creativeOf).toEqual({
      a1: ["cr-1", "Summer"],
      a2: ["cr-1", "Summer"],
      a3: ["cr-2", "Winter"],
      a4: [null, null],
    })
  })

  test("campaign and ad set rows carry no creative", async () => {
    for (const level of ["campaign", "adSet"] as const) {
      const report = await ready({ level })
      expect(report.rows.length).toBeGreaterThan(0)
      expect(
        report.rows.every(
          (row) => row.creativeId === null && row.creativeName === null,
        ),
      ).toBe(true)
    }
  })

  test("the creativeId filter keeps that creative's ads; totals and status counts cover only them", async () => {
    const report = await ready({ creativeId: "cr-1", perPage: 100 })

    expect(report.rows.map((row) => row.adKey).sort()).toEqual(["a1", "a2"])
    expect(report.totals.conversations).toBe(5)
    expect(report.totalCount).toBe(2)
    // a1 is on, a2 is paused: the counts ignore the status filter but not the creative.
    expect(report.statusCounts).toEqual({
      on: 1,
      off: 1,
      deleted: 0,
      unknown: 0,
    })
  })

  test("the status filter narrows within the creative", async () => {
    const report = await ready({
      creativeId: "cr-1",
      status: "on",
      perPage: 100,
    })

    expect(report.rows.map((row) => row.adKey)).toEqual(["a1"])
    expect(report.statusCounts).toEqual({
      on: 1,
      off: 1,
      deleted: 0,
      unknown: 0,
    })
  })

  test("an unknown creative matches nothing, and an ad with no creative never matches one", async () => {
    const report = await ready({ creativeId: "nope", perPage: 100 })

    expect(report.rows).toEqual([])
    expect(report.totalCount).toBe(0)
  })

  test("the input takes an id like the campaign and ad set ones: trimmed, not empty, up to 256 characters", () => {
    const parse = (creativeId: string) =>
      adsAttributedAdsQuerySchema.safeParse({ ...request, creativeId })

    expect(parse("").success).toBe(false)
    expect(parse("   ").success).toBe(false)
    expect(parse("x".repeat(256)).success).toBe(true)
    expect(parse("x".repeat(257)).success).toBe(false)
    const trimmed = parse(" cr-1 ")
    expect(trimmed.success && trimmed.data.creativeId).toBe("cr-1")
  })

  test("the filter is optional: without it every ad is listed", async () => {
    const report = await ready({ perPage: 100 })

    expect(report.totalCount).toBe(4)
  })
})

describe("counted starts", () => {
  const conversationFact = [{ ...fact("a1"), count: 2 }]
  const orderFact = [
    {
      ...fact("a1"),
      currency: "USD",
      newOrders: 2,
      closedOrders: 1,
      unknownOrders: 0,
      revenue: "10",
    },
  ]

  beforeEach(() => {
    mocks.readNetworkData.mockResolvedValue(network({ ads: [metaAdOf("a1")] }))
    mocks.countConversations.mockResolvedValue(conversationFact)
    mocks.countOrders.mockResolvedValue(orderFact)
    mocks.countPhonesByRow.mockResolvedValue([
      { ...fact("a1"), storedCampaignId: null, adSetId: null, count: 1 },
    ])
  })

  const fromOf = (mock: typeof mocks.countConversations) =>
    (mock.mock.calls[0]?.[0] as { from: Date }).from

  test("countedStartOf: the latest of range start, marker and retention; null when nothing is in range", () => {
    const days = {
      from: new Date("2026-12-01T00:00:00Z"),
      to: new Date("2026-12-03T00:00:00Z"),
    }
    const old = new Date("2020-01-01T00:00:00Z")
    expect(countedStartOf(null, days, old)).toBeNull()
    expect(
      countedStartOf(new Date("2026-12-03T00:00:00Z"), days, old),
    ).toBeNull()
    expect(
      countedStartOf(new Date("2026-12-05T00:00:00Z"), days, old),
    ).toBeNull()
    expect(countedStartOf(new Date("2026-12-02T06:00:00Z"), days, old)).toEqual(
      new Date("2026-12-02T06:00:00Z"),
    )
    expect(countedStartOf(new Date("2026-11-01T00:00:00Z"), days, old)).toEqual(
      days.from,
    )
    expect(
      countedStartOf(
        new Date("2026-11-01T00:00:00Z"),
        days,
        new Date("2026-12-02T12:00:00Z"),
      ),
    ).toEqual(new Date("2026-12-02T12:00:00Z"))
    expect(
      countedStartOf(old, days, new Date("2026-12-04T00:00:00Z")),
    ).toBeNull()
  })

  test("a range wholly after the marker is counted from its start, as before", async () => {
    const report = await ready()

    expect(report.coverage).toMatchObject({
      complete: true,
      countedFrom: "2026-12-01T00:00:00.000Z",
    })
    expect(report.orderCoverage.countedFrom).toBe("2026-12-01T00:00:00.000Z")
    expect(fromOf(mocks.countConversations)).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    )
    expect(report.rows[0]).toMatchObject({ conversations: 2, newOrders: 2 })
  })

  test("a range wholly before the marker reads nothing: countedFrom null, numbers null", async () => {
    markers({
      since: "2026-12-10T00:00:00.000Z",
      orders: "2026-12-10T00:00:00.000Z",
    })

    const report = await ready()

    expect(report.coverage).toMatchObject({
      complete: false,
      countedFrom: null,
    })
    expect(report.orderCoverage).toMatchObject({
      complete: false,
      countedFrom: null,
    })
    expect(mocks.countConversations).not.toHaveBeenCalled()
    expect(mocks.countOrders).not.toHaveBeenCalled()
    expect(mocks.countPhonesByRow).not.toHaveBeenCalled()
    expect(report.rows[0]).toMatchObject({
      conversations: null,
      phones: null,
      newOrders: null,
      networkData: { spend: 10 },
    })
    expect(report.totals.phones).toBeNull()
  })

  test("a range straddling the marker is read from the marker: numbers are there, complete stays false", async () => {
    markers({
      since: "2026-12-02T06:00:00.000Z",
      orders: "2026-11-01T00:00:00.000Z",
    })

    const report = await ready({
      level: "campaign",
      phoneCountMode: "perContact",
    })

    expect(report.coverage).toEqual({
      countedSince: "2026-12-02T06:00:00.000Z",
      complete: false,
      countedFrom: "2026-12-02T06:00:00.000Z",
    })
    const marker = new Date("2026-12-02T06:00:00.000Z")
    // Both phone queries (per ad for the parents, then per row) and the distinct recount use it.
    expect(mocks.countPhonesByRow).toHaveBeenCalledTimes(2)
    for (const [call] of mocks.countPhonesByRow.mock.calls) {
      expect((call as { scope: { from: Date } }).scope.from).toEqual(marker)
    }
    expect(fromOf(mocks.countConversations)).toEqual(marker)
    expect(
      (
        mocks.countDistinctPhones.mock.calls[0]?.[0] as {
          scope: { from: Date }
        }
      ).scope.from,
    ).toEqual(marker)
    // Orders are fully counted: their own scope starts with the range.
    expect(fromOf(mocks.countOrders)).toEqual(new Date("2026-12-01T00:00:00Z"))
    expect(report.orderCoverage.complete).toBe(true)
    expect(report.rows[0]).toMatchObject({ conversations: 2, newOrders: 2 })
    expect(report.totals.conversations).toBe(2)
  })

  test("orders have their own marker: one family partial, the other not counted", async () => {
    markers({
      since: "2026-11-01T00:00:00.000Z",
      orders: "2026-12-02T00:00:00.000Z",
    })
    const partialOrders = await ready()
    expect(partialOrders.coverage.complete).toBe(true)
    expect(partialOrders.orderCoverage).toMatchObject({
      complete: false,
      countedFrom: "2026-12-02T00:00:00.000Z",
    })
    expect(fromOf(mocks.countOrders)).toEqual(new Date("2026-12-02T00:00:00Z"))
    expect(fromOf(mocks.countConversations)).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    )
    expect(partialOrders.rows[0]?.newOrders).toBe(2)

    mocks.countOrders.mockClear()
    markers({ since: "2026-11-01T00:00:00.000Z", orders: undefined })
    const noOrders = await ready()
    expect(noOrders.orderCoverage).toMatchObject({
      countedSince: null,
      countedFrom: null,
    })
    expect(mocks.countOrders).not.toHaveBeenCalled()
    expect(noOrders.rows[0]).toMatchObject({
      conversations: 2,
      newOrders: null,
      closeRate: null,
    })
  })

  test("the retention cutoff later than the marker is where counting starts", async () => {
    markers({
      since: "2020-01-01T00:00:00.000Z",
      orders: "2020-01-01T00:00:00.000Z",
    })
    // A frozen clock: the test and the report read the same cutoff.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2027-01-02T10:30:00Z"),
    })
    const cutoff = factRetentionCutoff()
    const day = 24 * 60 * 60 * 1000

    const report = await ready({
      from: new Date(cutoff.getTime() - day).toISOString(),
      to: new Date(cutoff.getTime() + day).toISOString(),
    })

    expect(report.coverage.complete).toBe(false)
    expect(report.coverage.countedFrom).toBe(cutoff.toISOString())
    expect(fromOf(mocks.countConversations)).toEqual(cutoff)

    // A range entirely older than the retention is not counted at all.
    mocks.countConversations.mockClear()
    const older = await ready({
      from: new Date(cutoff.getTime() - 5 * day).toISOString(),
      to: new Date(cutoff.getTime() - 3 * day).toISOString(),
    })
    expect(older.coverage.countedFrom).toBeNull()
    expect(mocks.countConversations).not.toHaveBeenCalled()
  })

  test("straddling with withConversationsOnly still returns the rows with conversations", async () => {
    markers({
      since: "2026-12-02T00:00:00.000Z",
      orders: "2026-12-02T00:00:00.000Z",
    })

    const report = await ready({ withConversationsOnly: true })

    expect(report.rows.map((row) => row.key)).toEqual(["meta:a1"])
    expect(report.totals.conversations).toBe(2)
  })
})

describe("descriptions of the attributed schema", () => {
  const rowShape = (name: string) =>
    (
      adsAttributedAdsSchema.options[0].shape.rows.element.shape as Record<
        string,
        { description?: string }
      >
    )[name]

  test("the inbox and channel filters and the coverage say what this report does; the time report keeps its own text", () => {
    const { shape } = adsAttributedAdsQuerySchema
    expect(shape.inboxIds.description).toContain("Facebook Page")
    expect(shape.channel.description).toContain("Facebook Pages")
    const ready = adsAttributedAdsSchema.options[0].shape
    expect(ready.coverage.shape.countedFrom.description).toContain(
      "Null when nothing in the range is counted",
    )
    expect(ready.coverage.shape.complete.description).toContain("countedFrom")
    expect(ready.orderCoverage.shape.complete.description).toContain(
      "countedFrom",
    )

    const timeCoverage =
      adsTimeReportSchema.shape.totals.shape.coverage.shape.complete
    expect(timeCoverage.description).toContain(
      "False when the period starts before `countedSince`",
    )
    expect(timeCoverage.description).not.toContain("countedFrom")
  })

  test("no metric says 'fully counted'; they say from when they count", () => {
    for (const name of [
      "conversations",
      "phones",
      "newOrders",
      "closedOrders",
      "unknownOrders",
      "closeRate",
      "revenueByCurrency",
    ]) {
      const { description } = rowShape(name) ?? {}
      expect(description, name).not.toContain("fully counted")
      expect(description, name).toContain("countedFrom")
    }
    expect(rowShape("networkData")?.description).toContain("Facebook Page")
  })
})

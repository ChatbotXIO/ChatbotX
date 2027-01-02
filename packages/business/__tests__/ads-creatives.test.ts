import { beforeEach, describe, expect, test, vi } from "vitest"
import type { AttributedAdsRow } from "../src/ads-attribution/attributed-ads-schema"
import type { AdsCreativesInput } from "../src/ads-creatives/schema"

// ---------------------------------------------------------------------------
// `listAdsCreatives` over a built per-ad report: grouping, scope, state, order
// of operations, metrics, phones, cost per conversation, ranking, search, the
// failure states, and what it hands the content and fatigue reads. The report,
// the content read and the fatigue read each have their own tests; here they
// are the fakes below.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  build: vi.fn(),
  /** The reporting sources the build's Meta read resolved. */
  metaSources: vi.fn(),
  /** `resolveReportingSources` itself: a load must never call it again. */
  resolveSources: vi.fn(),
  details: vi.fn(),
  fatigue: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/ads-attribution/attributed-ads", () => ({
  buildAdsAttributedAdsWithSources: async (input: unknown) => ({
    report: await mocks.build(input),
    metaSources: await mocks.metaSources(),
  }),
}))
vi.mock("../src/ads-analytics/reporting-sources", () => ({
  resolveReportingSources: mocks.resolveSources,
}))
vi.mock("../src/ads-creatives/details", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ads-creatives/details")>()),
  readCreativeDetails: mocks.details,
}))
vi.mock("../src/ads-creatives/fatigue", () => ({
  readCreativeFatigue: mocks.fatigue,
}))

const { listAdsCreatives } = await import("../src/ads-creatives/service")
const { ConversionsRequestError } = await import("../src/conversions/errors")

const SORT_CURRENCY_REQUIRED = /sortCurrency/

const RANGE = {
  from: "2026-06-01T00:00:00+07:00",
  to: "2026-06-08T00:00:00+07:00",
}

const request = (overrides: Partial<AdsCreativesInput> = {}) =>
  listAdsCreatives({
    workspaceId: "1",
    adAccountId: "act_1",
    ...RANGE,
    ...overrides,
  })

const ready = async (overrides: Partial<AdsCreativesInput> = {}) => {
  const result = await request(overrides)
  if (result.state !== "ready") {
    throw new Error(`Expected ready, got ${result.state}`)
  }
  return result
}

type AdSpec = {
  adKey: string
  creativeId?: string | null
  creativeName?: string | null
  name?: string | null
  spend?: number
  impressions?: number
  clicks?: number
  status?: "active" | "paused" | "archived" | "deleted" | "unknown" | null
  conversations?: number | null
  phones?: number | null
  newOrders?: number | null
  closedOrders?: number | null
  revenue?: { currency: string; amount: string }[] | null
  messaging?: number | null
  network?: "meta" | "google"
}

const STATUS_WORD = {
  active: "ACTIVE",
  paused: "PAUSED",
  archived: "ARCHIVED",
  deleted: "DELETED",
  unknown: null,
} as const

/** One Meta ad row of the per-ad report, as `buildAdsAttributedAdsWithSources` returns it. */
const adRow = (spec: AdSpec): AttributedAdsRow => {
  const spend = spec.spend ?? 10
  const impressions = spec.impressions ?? 1000
  const clicks = spec.clicks ?? 10
  const status = spec.status === undefined ? "active" : spec.status
  return {
    key: `meta:${spec.adKey}`,
    network: spec.network ?? "meta",
    adKey: spec.adKey,
    campaignId: "c1",
    name: spec.name === undefined ? `Ad ${spec.adKey}` : spec.name,
    campaignName: "Campaign",
    adSetId: "s1",
    adSetName: "Set",
    adAccountId: "act_1",
    creativeId:
      spec.creativeId === undefined ? `cr-${spec.adKey}` : spec.creativeId,
    creativeName:
      spec.creativeName === undefined
        ? `Creative of ${spec.adKey}`
        : spec.creativeName,
    unnamedAd: null,
    entityStatus:
      status === null
        ? null
        : {
            status: status === "unknown" ? "unknown" : status,
            configuredStatus: STATUS_WORD[status],
            effectiveStatus: STATUS_WORD[status],
          },
    conversations: spec.conversations === undefined ? 2 : spec.conversations,
    phones: spec.phones === undefined ? 1 : spec.phones,
    newOrders: spec.newOrders === undefined ? 0 : spec.newOrders,
    closedOrders: spec.closedOrders === undefined ? 0 : spec.closedOrders,
    unknownOrders: 0,
    closeRate: null,
    revenueByCurrency: spec.revenue === undefined ? [] : spec.revenue,
    networkData: {
      currency: "USD",
      spend,
      impressions,
      reach: null,
      frequency: null,
      clicks,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
      cpc: clicks > 0 ? spend / clicks : null,
      cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
      linkClicks: null,
      linkCtr: null,
      linkCpc: null,
      messagingConversationsStarted: spec.messaging ?? null,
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
      budget: null,
      status: status === null ? null : status,
      configuredStatus: status === null ? null : STATUS_WORD[status],
      effectiveStatus: status === null ? null : STATUS_WORD[status],
      reviewFeedback: [],
    },
  }
}

const coverageOf = (overrides: Record<string, unknown> = {}) => ({
  countedSince: "2026-05-01T00:00:00.000Z",
  complete: true,
  countedFrom: "2026-05-31T17:00:00.000Z",
  ...overrides,
})

const metaCoverage = (overrides: Record<string, unknown> = {}) => ({
  network: "meta",
  state: "connected",
  dataLevel: "ad",
  metricBasis: "native",
  timezone: "Asia/Ho_Chi_Minh",
  dataAsOf: "2026-06-08T03:00:00.000Z",
  isStale: false,
  insights: {
    coverage: "complete",
    delivery: { source: "stored", dataAsOf: 1_780_000_000_000 },
    isDelayed: false,
    reach: { source: "live" },
  },
  ...overrides,
})

const builtOf = (
  rows: AttributedAdsRow[],
  overrides: Record<string, unknown> = {},
) => ({
  state: "ready",
  level: "ad",
  timezone: "Asia/Ho_Chi_Minh",
  requestedRange: {
    from: "2026-05-31T17:00:00.000Z",
    to: "2026-06-07T17:00:00.000Z",
  },
  effectiveRange: {
    from: "2026-05-31T17:00:00.000Z",
    to: "2026-06-07T17:00:00.000Z",
  },
  expandedToWholeDays: false,
  attributionVersion: "last_touch_7d_v1",
  phoneCountMode: "perAdClick",
  dataAsOf: "2026-06-08T03:00:01.000Z",
  provisionalSince: "2026-06-05T03:00:00.000Z",
  coverage: coverageOf(),
  orderCoverage: coverageOf(),
  statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
  rows,
  totals: {},
  networkCoverage: [metaCoverage()],
  networkCapabilities: [],
  ...overrides,
})

const useReport = (
  rows: AttributedAdsRow[],
  overrides: Record<string, unknown> = {},
) => mocks.build.mockResolvedValue(builtOf(rows, overrides))

const unknownFatigue = {
  state: "unknown",
  reason: "notCovered",
  lastCtr: null,
  previousCtr: null,
  lastImpressions: null,
  previousImpressions: null,
  windows: {
    last: { from: "2026-06-01", to: "2026-06-07" },
    previous: { from: "2026-05-25", to: "2026-05-31" },
  },
  accountTimezone: "Asia/Ho_Chi_Minh",
  dataAsOf: null,
  ruleVersion: 1,
}

beforeEach(() => {
  mocks.build.mockReset()
  mocks.resolveSources.mockReset()
  mocks.metaSources.mockReset().mockResolvedValue({
    accounts: [
      {
        id: "act_1",
        name: "Acme",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
      },
    ],
  })
  mocks.details
    .mockReset()
    .mockImplementation(
      async (input: { requests: { creativeId: string }[] }) => ({
        byCreativeId: new Map(
          input.requests.map((entry) => [
            entry.creativeId,
            {
              status: "ready",
              content: {
                format: "image",
                text: `Text ${entry.creativeId}`,
                title: null,
                thumbnailUrl: `https://cdn/${entry.creativeId}.jpg`,
                videoId: null,
                assetCounts: null,
              },
            },
          ]),
        ),
        warning: null,
      }),
    )
  mocks.fatigue
    .mockReset()
    .mockImplementation(
      async (input: { adKeysByCreative: Map<string, string[]> }) =>
        new Map(
          [...input.adKeysByCreative.keys()].map((creativeId) => [
            creativeId,
            unknownFatigue,
          ]),
        ),
    )
  useReport([adRow({ adKey: "1" })])
})

describe("the report it builds", () => {
  test("one Meta account at ad level with the range, channel, inboxes and phone mode, and no status, search or creative filter", async () => {
    await ready({
      channel: "messenger",
      inboxIds: ["11", "12"],
      phoneCountMode: "perMessage",
      status: "on",
      search: "summer",
      sortBy: "ctr",
    })

    const [input] = mocks.build.mock.calls[0] as [Record<string, unknown>]
    expect(input).toEqual({
      workspaceId: "1",
      from: RANGE.from,
      to: RANGE.to,
      level: "ad",
      network: "meta",
      adAccountId: "act_1",
      channel: "messenger",
      inboxIds: ["11", "12"],
      phoneCountMode: "perMessage",
    })
    expect(input).not.toHaveProperty("status")
    expect(input).not.toHaveProperty("search")
    expect(input).not.toHaveProperty("creativeId")
  })

  test("omitted scope options are not sent down", async () => {
    await ready()

    expect(mocks.build.mock.calls[0]?.[0]).toEqual({
      workspaceId: "1",
      from: RANGE.from,
      to: RANGE.to,
      level: "ad",
      network: "meta",
      adAccountId: "act_1",
    })
  })

  test("the account is required and must look like a Meta account", async () => {
    await expect(
      listAdsCreatives({ workspaceId: "1", ...RANGE } as never),
    ).rejects.toThrow()
    await expect(request({ adAccountId: "1234" })).rejects.toThrow()
    await expect(request({ sortBy: "revenue" })).rejects.toThrow(
      SORT_CURRENCY_REQUIRED,
    )
  })
})

describe("grouping ads by creative", () => {
  test("ads that share a creative are one creative, with their numbers summed and the ratios recomputed from the sums", async () => {
    useReport([
      adRow({
        adKey: "1",
        creativeId: "cr-A",
        spend: 10,
        impressions: 1000,
        clicks: 10,
        conversations: 2,
        phones: 1,
        messaging: 3,
      }),
      adRow({
        adKey: "2",
        creativeId: "cr-A",
        spend: 30,
        impressions: 3000,
        clicks: 50,
        conversations: 4,
        phones: 2,
        messaging: 1,
      }),
      adRow({ adKey: "3", creativeId: "cr-B", spend: 5 }),
    ])

    const result = await ready()

    const shared = result.creatives.find((entry) => entry.creativeId === "cr-A")
    expect(shared?.ads).toMatchObject({ count: 2 })
    expect(shared?.metrics).toMatchObject({
      spend: 40,
      impressions: 4000,
      clicks: 60,
      ctr: 1.5,
      cpc: 40 / 60,
      cpm: 10,
      messagingConversationsStarted: 4,
    })
    expect(shared?.ours).toMatchObject({ conversations: 6, phones: 3 })
    expect(shared?.deliveredInRange).toBe(true)
    expect(result.creatives).toHaveLength(2)
    expect(result.totalCount).toBe(2)
  })

  test("the ads of a creative are listed most spend first, only the first 20, and the first is the one Meta is asked about", async () => {
    useReport(
      Array.from({ length: 25 }, (_, i) =>
        adRow({
          adKey: String(i + 1),
          creativeId: "cr-A",
          spend: i === 7 ? 999 : i + 1,
        }),
      ),
    )

    const result = await ready()

    const [creative] = result.creatives
    expect(creative?.ads.count).toBe(25)
    expect(creative?.ads.items).toHaveLength(20)
    expect(creative?.ads.items[0]?.adKey).toBe("8")
    const [details] = mocks.details.mock.calls[0] as [
      { requests: { creativeId: string; adId: string }[] },
    ]
    expect(details.requests).toEqual([{ creativeId: "cr-A", adId: "8" }])
  })

  test("Meta is asked about the top-spending ad that is not deleted, since a lookup never returns a deleted ad", async () => {
    useReport([
      adRow({ adKey: "1", creativeId: "cr-A", status: "deleted", spend: 99 }),
      adRow({ adKey: "2", creativeId: "cr-A", status: "active", spend: 5 }),
      adRow({ adKey: "3", creativeId: "cr-A", status: "paused", spend: 7 }),
    ])

    await ready({ status: "all" })

    const [details] = mocks.details.mock.calls[0] as [
      { requests: { creativeId: string; adId: string }[] },
    ]
    expect(details.requests).toEqual([{ creativeId: "cr-A", adId: "3" }])
  })

  test("a creative whose ads are all deleted still asks about its top spender", async () => {
    useReport([
      adRow({ adKey: "1", creativeId: "cr-A", status: "deleted", spend: 1 }),
      adRow({ adKey: "2", creativeId: "cr-A", status: "deleted", spend: 9 }),
    ])

    await ready({ status: "all" })

    expect(
      (mocks.details.mock.calls[0]?.[0] as { requests: unknown[] }).requests,
    ).toEqual([{ creativeId: "cr-A", adId: "2" }])
  })

  test("an ad whose creative Meta did not return, and a row of another network, are in no creative; the first are counted with their spend", async () => {
    useReport([
      adRow({ adKey: "1", creativeId: "cr-A", spend: 10 }),
      adRow({ adKey: "2", creativeId: null, creativeName: null, spend: 7 }),
      adRow({ adKey: "3", creativeId: null, creativeName: null, spend: 3 }),
      adRow({ adKey: "4", network: "google", spend: 100 }),
    ])

    const result = await ready()

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual(["cr-A"])
    expect(result.adsWithoutCreative).toEqual({ count: 2, spend: 10 })
    expect(result.totals.metrics.spend).toBe(10)
  })

  test("the page's creatives carry the content and the fatigue that were read for them", async () => {
    useReport([adRow({ adKey: "1", creativeId: "cr-A" })])

    const [creative] = (await ready()).creatives

    expect(creative).toMatchObject({
      creativeId: "cr-A",
      name: "Creative of 1",
      format: "image",
      text: "Text cr-A",
      thumbnailUrl: "https://cdn/cr-A.jpg",
      detailsStatus: "ready",
      fatigue: { state: "unknown", reason: "notCovered" },
    })
    const [fatigueInput] = mocks.fatigue.mock.calls[0] as [
      { adKeysByCreative: Map<string, string[]>; accountTimezone: string },
    ]
    expect([...fatigueInput.adKeysByCreative]).toEqual([["cr-A", ["1"]]])
    expect(fatigueInput.accountTimezone).toBe("Asia/Ho_Chi_Minh")
  })

  test("content and fatigue are read for the page's creatives only, never the whole account", async () => {
    useReport(
      Array.from({ length: 5 }, (_, i) =>
        adRow({ adKey: String(i + 1), spend: 100 - i }),
      ),
    )

    await ready({ perPage: 2, page: 2 })

    const [details] = mocks.details.mock.calls[0] as [
      { requests: { creativeId: string }[] },
    ]
    expect(details.requests.map((entry) => entry.creativeId)).toEqual([
      "cr-3",
      "cr-4",
    ])
  })

  test("an empty account is ready with no creatives, and Meta is not asked for content", async () => {
    useReport([])

    const result = await ready()

    expect(result.creatives).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.pageCount).toBe(0)
    expect(mocks.details).not.toHaveBeenCalled()
    expect(mocks.fatigue).not.toHaveBeenCalled()
  })

  test("a page of content that could not be read keeps the numbers, with the reason", async () => {
    mocks.details.mockResolvedValue({
      byCreativeId: new Map(),
      warning: { reason: "accountThrottled", retryAfterSeconds: 30 },
    })
    useReport([adRow({ adKey: "1", creativeId: "cr-A", spend: 12 })])

    const result = await ready()

    expect(result.detailsWarning).toEqual({
      reason: "accountThrottled",
      retryAfterSeconds: 30,
    })
    expect(result.creatives[0]).toMatchObject({
      detailsStatus: "notLoaded",
      format: "unknown",
      thumbnailUrl: null,
      metrics: { spend: 12 },
    })
  })
})

describe("state, status filter and the order of operations", () => {
  const mixed = () =>
    useReport([
      // cr-ON: one ad on, one paused: the creative is on.
      adRow({ adKey: "1", creativeId: "cr-ON", status: "active", spend: 10 }),
      adRow({ adKey: "2", creativeId: "cr-ON", status: "paused", spend: 20 }),
      // cr-OFF: paused and archived.
      adRow({ adKey: "3", creativeId: "cr-OFF", status: "paused", spend: 5 }),
      adRow({ adKey: "4", creativeId: "cr-OFF", status: "archived", spend: 1 }),
      // cr-UNKNOWN: Meta did not say.
      adRow({ adKey: "5", creativeId: "cr-UNKNOWN", status: null, spend: 2 }),
      // cr-MIXED: a paused ad and one of unknown state is not "off".
      adRow({ adKey: "6", creativeId: "cr-MIXED", status: "paused", spend: 3 }),
      adRow({
        adKey: "7",
        creativeId: "cr-MIXED",
        status: "unknown",
        spend: 4,
      }),
    ])

  test("a creative's state comes from its ads after grouping: on if any ad is on, off only when every ad is off or deleted, else unknown", async () => {
    mixed()

    const result = await ready({ status: "all" })

    expect(
      Object.fromEntries(
        result.creatives.map((entry) => [entry.creativeId, entry.state]),
      ),
    ).toEqual({
      "cr-ON": "on",
      "cr-OFF": "off",
      "cr-UNKNOWN": "unknown",
      "cr-MIXED": "unknown",
    })
    const ads = result.creatives.find(
      (entry) => entry.creativeId === "cr-ON",
    )?.ads
    expect(ads?.items.map((ad) => [ad.adKey, ad.state])).toEqual([
      ["2", "off"],
      ["1", "on"],
    ])
  })

  test("the status filter runs after grouping: a creative with one ad on stays in `on` with its paused ad's numbers", async () => {
    mixed()

    const result = await ready({ status: "on" })

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual(["cr-ON"])
    expect(result.creatives[0]?.metrics.spend).toBe(30)
    expect(result.creatives[0]?.ads.count).toBe(2)
  })

  test("statusCounts ignore the status filter, totals follow it, and paging follows it", async () => {
    mixed()

    const off = await ready({ status: "off" })
    const all = await ready({ status: "all" })

    expect(off.statusCounts).toEqual({ on: 1, off: 1, unknown: 2 })
    expect(all.statusCounts).toEqual(off.statusCounts)
    expect(off.creatives.map((entry) => entry.creativeId)).toEqual(["cr-OFF"])
    expect(off.totals.metrics.spend).toBe(6)
    expect(off.totalCount).toBe(1)
    expect(all.totals.metrics.spend).toBe(45)
    expect(all.totalCount).toBe(4)
  })

  test("the default keeps every creative but those whose ads are all deleted", async () => {
    useReport([
      adRow({ adKey: "1", creativeId: "cr-A", status: "active" }),
      adRow({ adKey: "2", creativeId: "cr-GONE", status: "deleted" }),
    ])

    const byDefault = await ready()
    const everything = await ready({ status: "all" })

    expect(byDefault.creatives.map((entry) => entry.creativeId)).toEqual([
      "cr-A",
    ])
    expect(everything.creatives).toHaveLength(2)
    expect(
      everything.creatives.find((entry) => entry.creativeId === "cr-GONE")
        ?.state,
    ).toBe("off")
  })

  test("statusCounts count the creatives that match the search, whatever the status", async () => {
    mixed()

    const result = await ready({ search: "cr-ON", status: "off" })

    expect(result.statusCounts).toEqual({ on: 1, off: 0, unknown: 0 })
    expect(result.creatives).toEqual([])
  })
})

describe("search", () => {
  const catalog = () =>
    useReport([
      adRow({
        adKey: "11",
        creativeId: "cr-1",
        creativeName: "Summer sale",
        name: "Banner A",
        spend: 50,
      }),
      adRow({
        adKey: "22",
        creativeId: "cr-2",
        creativeName: "Winter promo",
        name: "Carousel B",
        spend: 40,
      }),
      adRow({
        adKey: "33",
        creativeId: "cr-3",
        creativeName: null,
        name: "Story C",
        spend: 30,
      }),
    ])

  test.each([
    ["the creative's name", "SUMMER", ["cr-1"]],
    ["the creative's id", "cr-2", ["cr-2"]],
    ["the name of one of its ads", "story c", ["cr-3"]],
    ["the id of one of its ads", "22", ["cr-2"]],
  ])("matches %s, case-insensitively", async (_name, search, expected) => {
    catalog()

    const result = await ready({ search })

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual(expected)
  })

  test("runs over every creative before paging: a match on a later page is found on the first", async () => {
    catalog()

    const result = await ready({ search: "story", perPage: 1, page: 1 })

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual(["cr-3"])
    expect(result.totalCount).toBe(1)
    expect(result.pageCount).toBe(1)
    expect(result.totals.metrics.spend).toBe(30)
  })

  test("does not search the creative's text", async () => {
    catalog()

    const result = await ready({ search: "Text cr-1" })

    expect(result.creatives).toEqual([])
  })
})

describe("phones by mode", () => {
  const twoAds = () =>
    useReport(
      [
        adRow({ adKey: "1", creativeId: "cr-A", phones: 2 }),
        adRow({ adKey: "2", creativeId: "cr-A", phones: 3 }),
      ],
      { phoneCountMode: "perAdClick" },
    )

  test("perAdClick is summed over the ads: a click names one ad, so no phone is in two ads", async () => {
    twoAds()

    const result = await ready()

    expect(result.phoneCountMode).toBe("perAdClick")
    expect(result.creatives[0]?.ours.phones).toBe(5)
    expect(result.creatives[0]?.phonesUnavailable).toBeNull()
    expect(result.totals.ours.phones).toBe(5)
    expect(result.totals.phonesUnavailable).toBeNull()
  })

  test("perMessage is summed too", async () => {
    useReport(
      [adRow({ adKey: "1", phones: 2 }), adRow({ adKey: "2", phones: 3 })],
      {
        phoneCountMode: "perMessage",
      },
    )

    expect((await ready()).totals.ours.phones).toBe(5)
  })

  test("perContact is not additive: null with the reason on the creative and on the totals", async () => {
    useReport(
      [
        adRow({ adKey: "1", creativeId: "cr-A", phones: 2 }),
        adRow({ adKey: "2", creativeId: "cr-A", phones: 3 }),
      ],
      { phoneCountMode: "perContact" },
    )

    const result = await ready()

    expect(result.phoneCountMode).toBe("perContact")
    expect(result.creatives[0]).toMatchObject({
      ours: { phones: null },
      phonesUnavailable: "perContactNotAdditive",
    })
    expect(result.totals).toMatchObject({
      ours: { phones: null },
      phonesUnavailable: "perContactNotAdditive",
    })
  })

  test("nothing counted yet for conversations: conversations and phones are null, not 0", async () => {
    useReport([adRow({ adKey: "1", conversations: null, phones: null })], {
      coverage: coverageOf({ countedFrom: null, complete: false }),
    })

    const [creative] = (await ready()).creatives

    expect(creative?.ours).toMatchObject({ conversations: null, phones: null })
  })
})

describe("orders and revenue", () => {
  test("order counts and revenue per currency are summed over the ads, with the close rate recomputed", async () => {
    useReport([
      adRow({
        adKey: "1",
        creativeId: "cr-A",
        newOrders: 3,
        closedOrders: 1,
        revenue: [{ currency: "USD", amount: "10.5" }],
      }),
      adRow({
        adKey: "2",
        creativeId: "cr-A",
        newOrders: 1,
        closedOrders: 1,
        revenue: [
          { currency: "USD", amount: "4.25" },
          { currency: "VND", amount: "1000" },
        ],
      }),
    ])

    const [creative] = (await ready()).creatives

    expect(creative?.ours).toMatchObject({
      newOrders: 4,
      closedOrders: 2,
      closeRate: 0.5,
      revenueByCurrency: [
        { currency: "USD", amount: "14.75" },
        { currency: "VND", amount: "1000" },
      ],
    })
  })

  test("orders have their own counting start: not counted there is null while conversations are counted", async () => {
    useReport([adRow({ adKey: "1", closedOrders: 1 })], {
      orderCoverage: coverageOf({ countedFrom: null, complete: false }),
    })

    const result = await ready()

    expect(result.creatives[0]?.ours).toMatchObject({
      conversations: 2,
      newOrders: null,
      closedOrders: null,
      revenueByCurrency: null,
    })
    expect(result.orderCoverage.countedFrom).toBeNull()
    expect(result.coverage.countedFrom).not.toBeNull()
  })
})

describe("cost per conversation", () => {
  const oneAd = (overrides: Record<string, unknown> = {}) =>
    useReport([adRow({ adKey: "1", spend: 30, conversations: 6 })], overrides)

  test("spend over our conversations when they are counted for the whole range and both sides cut days in the same zone", async () => {
    oneAd()

    const result = await ready()

    expect(result.creatives[0]?.ours.costPerConversation).toEqual({
      value: 5,
      reason: null,
    })
    expect(result.totals.ours.costPerConversation.value).toBe(5)
    expect(result.attributionTimezone).toBe("Asia/Ho_Chi_Minh")
    expect(result.adAccount.timezone).toBe("Asia/Ho_Chi_Minh")
  })

  test("a range counted only from a later start is partlyCounted: the spend covers days the conversations do not", async () => {
    oneAd({ coverage: coverageOf({ complete: false }) })

    const [creative] = (await ready()).creatives

    expect(creative?.ours.costPerConversation).toEqual({
      value: null,
      reason: "partlyCounted",
    })
    expect(creative?.ours.conversations).toBe(6)
  })

  test("nothing counted at all is partlyCounted too", async () => {
    useReport([adRow({ adKey: "1", conversations: null })], {
      coverage: coverageOf({ complete: false, countedFrom: null }),
    })

    expect((await ready()).creatives[0]?.ours.costPerConversation.reason).toBe(
      "partlyCounted",
    )
  })

  test("the workspace and the ad account cut days in different zones: timezoneMismatch, with both zones in the answer", async () => {
    oneAd({ timezone: "America/New_York" })

    const result = await ready()

    expect(result.creatives[0]?.ours.costPerConversation).toEqual({
      value: null,
      reason: "timezoneMismatch",
    })
    expect(result.attributionTimezone).toBe("America/New_York")
    expect(result.adAccount.timezone).toBe("Asia/Ho_Chi_Minh")
    expect(result.totals.ours.costPerConversation.reason).toBe(
      "timezoneMismatch",
    )
  })

  test.each([
    ["an alias of the same zone", "Asia/Saigon", "Asia/Ho_Chi_Minh"],
    ["the same zone across a clock change", "Europe/Berlin", "Europe/Berlin"],
  ])("%s is not a mismatch", async (_name, workspaceZone, accountZone) => {
    mocks.metaSources.mockResolvedValue({
      accounts: [
        { id: "act_1", name: "Acme", currency: "USD", timezone: accountZone },
      ],
    })
    // The range crosses the 2026-03-29 clock change in Europe.
    oneAd({
      timezone: workspaceZone,
      effectiveRange: {
        from: "2026-03-27T23:00:00.000Z",
        to: "2026-03-31T22:00:00.000Z",
      },
    })

    const [creative] = (await ready()).creatives

    expect(creative?.ours.costPerConversation).toEqual({
      value: 5,
      reason: null,
    })
  })

  test("two zones that differ on some days of the range are a mismatch even when their offsets agree today", async () => {
    mocks.metaSources.mockResolvedValue({
      accounts: [
        {
          id: "act_1",
          name: "Acme",
          currency: "USD",
          timezone: "Europe/London",
        },
      ],
    })
    oneAd({ timezone: "Africa/Abidjan" })

    expect((await ready()).creatives[0]?.ours.costPerConversation.reason).toBe(
      "timezoneMismatch",
    )
  })

  test("no conversation in the range has no cost", async () => {
    useReport([adRow({ adKey: "1", spend: 30, conversations: 0 })])

    expect((await ready()).creatives[0]?.ours.costPerConversation).toEqual({
      value: null,
      reason: "noConversations",
    })
  })
})

describe("ranking and paging", () => {
  const ranked = () =>
    useReport([
      adRow({ adKey: "1", spend: 10, impressions: 5000, clicks: 50 }),
      adRow({ adKey: "2", spend: 30, impressions: 5000, clicks: 100 }),
      adRow({ adKey: "3", spend: 20, impressions: 100, clicks: 50 }),
      adRow({ adKey: "4", spend: 20, impressions: 5000, clicks: 25 }),
    ])

  test("the default is spend, biggest first, ties by creative id", async () => {
    ranked()

    const result = await ready()

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual([
      "cr-2",
      "cr-3",
      "cr-4",
      "cr-1",
    ])
    expect(result.rankRule).toEqual({ sortBy: "spend", minImpressions: null })
    expect(result.creatives.every((entry) => entry.rankEligible)).toBe(true)
  })

  test("a ratio key ranks only creatives with enough impressions: the rest follow, marked, even with the best ratio", async () => {
    ranked()

    const result = await ready({ sortBy: "ctr" })

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual([
      "cr-2",
      "cr-1",
      "cr-4",
      "cr-3",
    ])
    expect(
      result.creatives.map((entry) => [entry.rankEligible, entry.rankReason]),
    ).toEqual([
      [true, null],
      [true, null],
      [true, null],
      [false, "notEnoughData"],
    ])
    expect(result.rankRule).toEqual({ sortBy: "ctr", minImpressions: 1000 })
  })

  test("a cost key is best first ascending by default, and the direction can be asked", async () => {
    ranked()

    const cheapest = await ready({ sortBy: "cpc" })
    const dearest = await ready({ sortBy: "cpc", sortDirection: "desc" })

    expect(cheapest.creatives.map((entry) => entry.creativeId)[0]).toBe("cr-1")
    expect(dearest.creatives.map((entry) => entry.creativeId)[0]).toBe("cr-4")
  })

  test("revenue sorts in the asked currency", async () => {
    useReport([
      adRow({ adKey: "1", revenue: [{ currency: "USD", amount: "5" }] }),
      adRow({
        adKey: "2",
        revenue: [
          { currency: "USD", amount: "9" },
          { currency: "VND", amount: "1" },
        ],
      }),
      adRow({ adKey: "3", revenue: [{ currency: "VND", amount: "5000" }] }),
    ])

    const result = await ready({ sortBy: "revenue", sortCurrency: "USD" })

    expect(result.creatives.map((entry) => entry.creativeId)).toEqual([
      "cr-2",
      "cr-1",
      "cr-3",
    ])
    expect(result.totals.ours.revenueByCurrency).toEqual([
      { currency: "USD", amount: "14" },
      { currency: "VND", amount: "5001" },
    ])
  })

  test("pages are cut after the order, and the totals cover every creative, not the page", async () => {
    ranked()

    const second = await ready({ perPage: 2, page: 2 })

    expect(second.creatives.map((entry) => entry.creativeId)).toEqual([
      "cr-4",
      "cr-1",
    ])
    expect(second.totalCount).toBe(4)
    expect(second.pageCount).toBe(2)
    expect(second.page).toBe(2)
    expect(second.totals.metrics.spend).toBe(80)
  })
})

describe("what the answer says about its source", () => {
  test("the account, the zones, the counting coverage and the ranges are those of the report", async () => {
    useReport([adRow({ adKey: "1" })], { expandedToWholeDays: true })

    const result = await ready()

    expect(result).toMatchObject({
      adAccount: {
        id: "act_1",
        name: "Acme",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
      },
      attributionTimezone: "Asia/Ho_Chi_Minh",
      expandedToWholeDays: true,
      effectiveRange: {
        from: "2026-05-31T17:00:00.000Z",
        to: "2026-06-07T17:00:00.000Z",
      },
      totals: { currency: "USD" },
      source: { metricBasis: "summedAds", state: "connected" },
    })
    expect(result.coverage.countedFrom).toBe("2026-05-31T17:00:00.000Z")
    expect(result.orderCoverage.countedFrom).toBe("2026-05-31T17:00:00.000Z")
  })

  test("a fresh snapshot built from delayed stored numbers still says the numbers are late, with when they were read", async () => {
    useReport([adRow({ adKey: "1" })], {
      networkCoverage: [
        metaCoverage({
          isStale: false,
          insights: {
            coverage: "complete",
            delivery: { source: "stored", dataAsOf: 1_780_000_000_000 },
            isDelayed: true,
            reach: { source: "live" },
          },
        }),
      ],
    })

    const result = await ready()

    expect(result.isStale).toBe(false)
    expect(result.source.isStale).toBe(false)
    expect(result.source.insights).toEqual({
      coverage: "complete",
      delivery: { source: "stored", dataAsOf: 1_780_000_000_000 },
      isDelayed: true,
    })
  })

  test("delayed stored numbers of unknown freshness keep no time and stay late", async () => {
    useReport([adRow({ adKey: "1" })], {
      networkCoverage: [
        metaCoverage({
          insights: {
            coverage: "complete",
            delivery: { source: "stored", dataAsOf: null },
            isDelayed: true,
            reach: { source: "live" },
          },
        }),
      ],
    })

    expect((await ready()).source.insights).toMatchObject({
      delivery: { dataAsOf: null },
      isDelayed: true,
    })
  })

  test("numbers read from Meta now say so", async () => {
    useReport([adRow({ adKey: "1" })], {
      networkCoverage: [
        metaCoverage({
          insights: {
            coverage: "none",
            delivery: { source: "live", dataAsOf: null },
            isDelayed: false,
            reach: { source: "live" },
          },
        }),
      ],
    })

    expect((await ready()).source.insights.delivery.source).toBe("live")
  })
})

describe("the failure states of the chosen account", () => {
  const withCoverage = (coverage: Record<string, unknown>) =>
    useReport([adRow({ adKey: "1" })], {
      networkCoverage: [coverage],
    })

  test.each([
    [
      "no Meta connection at all",
      {
        network: "meta",
        state: "notConnected",
        dataLevel: null,
        metricBasis: null,
        timezone: null,
        dataAsOf: null,
        isStale: false,
      },
      { state: "notConnected" },
    ],
    [
      "a connection that needs a reconnect",
      metaCoverage({ state: "unavailable", reason: "reconnectRequired" }),
      { state: "reconnectRequired" },
    ],
    [
      "an account the connections cannot see",
      metaCoverage({ state: "unavailable", reason: "adAccountNotFound" }),
      { state: "adAccountNotFound" },
    ],
    [
      "too many ads",
      metaCoverage({ state: "unavailable", reason: "tooManyAds" }),
      { state: "tooLarge", reason: "tooManyAds" },
    ],
    [
      "too much data",
      metaCoverage({ state: "unavailable", reason: "tooMuchData" }),
      { state: "tooLarge", reason: "tooMuchData" },
    ],
    [
      "an account throttled with no usable snapshot",
      metaCoverage({
        state: "unavailable",
        reason: "accountThrottled",
        retryAfterSeconds: 120,
      }),
      {
        state: "unavailable",
        reason: "accountThrottled",
        retryAfterSeconds: 120,
      },
    ],
    [
      "an app throttled",
      metaCoverage({ state: "unavailable", reason: "appThrottled" }),
      { state: "unavailable", reason: "appThrottled" },
    ],
    [
      "Meta unavailable",
      metaCoverage({ state: "unavailable", reason: "providerUnavailable" }),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "the workspace's build budget",
      metaCoverage({
        state: "unavailable",
        reason: "rateLimited",
        retryAfterSeconds: 60,
      }),
      { state: "unavailable", reason: "rateLimited", retryAfterSeconds: 60 },
    ],
    [
      "a network the report cannot read",
      metaCoverage({ state: "unavailable", reason: "notSupported" }),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "the account itself left out of a partial read",
      metaCoverage({
        state: "partial",
        reason: "accountThrottled",
        excludedAccountCount: 1,
      }),
      { state: "unavailable", reason: "accountThrottled" },
    ],
  ])("%s", async (_name, coverage, expected) => {
    withCoverage(coverage)

    expect(await request()).toEqual(expected)
    // Nothing is read for a page that does not exist.
    expect(mocks.details).not.toHaveBeenCalled()
    expect(mocks.fatigue).not.toHaveBeenCalled()
  })

  test("a report with no Meta entry at all is not connected", async () => {
    useReport([adRow({ adKey: "1" })], { networkCoverage: [] })

    expect(await request()).toEqual({ state: "notConnected" })
  })

  test("an older read served while Meta fails now is ready and says so", async () => {
    withCoverage(metaCoverage({ isStale: true, retryAfterSeconds: 60 }))

    const result = await ready()

    expect(result.isStale).toBe(true)
    expect(result.source.isStale).toBe(true)
    expect(result.creatives).toHaveLength(1)
  })

  test("a partial read that left out no account (a connection's account list was incomplete) is ready", async () => {
    withCoverage(
      metaCoverage({
        state: "partial",
        reason: "providerUnavailable",
        excludedAccountCount: 0,
      }),
    )

    const result = await ready()

    expect(result.source.state).toBe("partial")
    expect(result.creatives).toHaveLength(1)
  })

  test("a genuinely empty account is ready with no creatives, not a failure", async () => {
    useReport([])

    expect((await ready()).creatives).toEqual([])
  })

  test.each([
    ["tooManyRows", { state: "tooLarge", reason: "tooManyRows" }],
    ["rangeTooLong", { state: "tooLarge", reason: "rangeTooLong" }],
  ])("the report's own %s is passed on", async (_name, failure) => {
    mocks.build.mockResolvedValue(failure)

    expect(await request()).toEqual(failure)
  })

  test("a range Meta no longer keeps is the caller's input, as in the ad report", async () => {
    withCoverage(metaCoverage({ state: "unavailable", reason: "rangeTooOld" }))

    await expect(request()).rejects.toBeInstanceOf(ConversionsRequestError)
  })

  test("the reporting sources are resolved once per load: the build's own are used, the service never resolves them again", async () => {
    const sources = {
      accounts: [
        {
          id: "act_1",
          name: "Acme",
          currency: "USD",
          timezone: "Asia/Ho_Chi_Minh",
        },
      ],
    }
    mocks.metaSources.mockResolvedValue(sources)
    useReport([adRow({ adKey: "1" })])

    await ready()

    expect(mocks.resolveSources).not.toHaveBeenCalled()
    expect(mocks.details.mock.calls[0]?.[0].sources).toBe(sources)
  })

  test("a report that carries no sources is an account not found", async () => {
    useReport([])
    mocks.metaSources.mockResolvedValue(undefined)

    expect(await request()).toEqual({ state: "adAccountNotFound" })
  })

  test("an account the sources do not list is not found", async () => {
    mocks.metaSources.mockResolvedValue({ accounts: [] })

    expect(await request()).toEqual({ state: "adAccountNotFound" })
  })
})

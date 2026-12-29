import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return { ...actual, googleAdsHttp: { post: mocks.post, get: mocks.get } }
})

const {
  getInsightRows,
  getInventoryEntities,
  getLevelEntities,
  getLevelMetrics,
  getLevelPurchases,
} = await import("../src/apis/reporting")

const credentials = { accessToken: "tok", developerToken: "dev" }
const CUSTOMER = "1234567890"
const range = { from: "2026-12-01", to: "2026-12-07" }

const sentQuery = (): string => mocks.post.mock.calls[0]?.[1].json.query
const stream = (results: unknown[]) =>
  mocks.post.mockResolvedValue([{ results }])

beforeEach(() => vi.clearAllMocks())

describe("level entities: no date, removed left out", () => {
  test("campaign: status, channel type and the budget, in one request", async () => {
    stream([
      {
        campaign: {
          id: "11",
          name: "Brand",
          status: "ENABLED",
          advertisingChannelType: "SEARCH",
        },
        campaignBudget: {
          id: "900",
          amountMicros: "50000000",
          explicitlyShared: true,
          referenceCount: "3",
        },
      },
      {
        campaign: {
          id: "12",
          name: "PMax",
          status: "PAUSED",
          advertisingChannelType: "PERFORMANCE_MAX",
        },
        campaignBudget: {
          id: "901",
          period: "CUSTOM_PERIOD",
          totalAmountMicros: "1000000000",
          referenceCount: "1",
        },
      },
    ])

    const entities = await getLevelEntities(credentials, CUSTOMER, "campaign")

    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.post.mock.calls[0]?.[0]).toBe(
      `customers/${CUSTOMER}/googleAds:searchStream`,
    )
    expect(sentQuery()).toBe(
      "SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.status, campaign_budget.id, campaign_budget.period, campaign_budget.amount_micros, campaign_budget.total_amount_micros, campaign_budget.explicitly_shared, campaign_budget.reference_count FROM campaign WHERE campaign.status != 'REMOVED' LIMIT 10001",
    )
    expect(entities).toEqual([
      {
        level: "campaign",
        id: "11",
        name: "Brand",
        adId: null,
        adType: null,
        campaignId: "11",
        campaignName: "Brand",
        channelType: "SEARCH",
        adGroupId: null,
        adGroupName: null,
        status: "ENABLED",
        // Period left out = Google's default, DAILY.
        budget: {
          id: "900",
          period: "DAILY",
          amountMicros: 50_000_000,
          totalAmountMicros: null,
          explicitlyShared: true,
          referenceCount: 3,
        },
      },
      expect.objectContaining({
        id: "12",
        channelType: "PERFORMANCE_MAX",
        status: "PAUSED",
        // `explicitlyShared: false` is left out of proto3 JSON.
        budget: {
          id: "901",
          period: "CUSTOM_PERIOD",
          amountMicros: null,
          totalAmountMicros: 1_000_000_000,
          explicitlyShared: false,
          referenceCount: 1,
        },
      }),
    ])
  })

  test("ad group", async () => {
    stream([
      {
        adGroup: { id: "21", name: "Shoes", status: "ENABLED" },
        campaign: { id: "11", name: "Brand" },
      },
    ])

    const entities = await getLevelEntities(credentials, CUSTOMER, "adGroup")

    expect(sentQuery()).toBe(
      "SELECT ad_group.id, ad_group.name, campaign.id, campaign.name, ad_group.status FROM ad_group WHERE ad_group.status != 'REMOVED' LIMIT 10001",
    )
    expect(entities).toEqual([
      expect.objectContaining({
        level: "adGroup",
        id: "21",
        name: "Shoes",
        campaignId: "11",
        adGroupId: "21",
        adGroupName: "Shoes",
        status: "ENABLED",
        budget: null,
      }),
    ])
  })

  test("ad: keyed adGroupId~adId, an ad without a name keeps its type", async () => {
    stream([
      {
        adGroupAd: {
          status: "ENABLED",
          ad: { id: "31", type: "RESPONSIVE_SEARCH_AD" },
        },
        adGroup: { id: "21", name: "Shoes" },
        campaign: { id: "11", name: "Brand" },
      },
    ])

    const entities = await getLevelEntities(credentials, CUSTOMER, "ad")

    expect(sentQuery()).toBe(
      "SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group.id, ad_group.name, campaign.id, campaign.name, ad_group_ad.status FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED' LIMIT 10001",
    )
    expect(entities).toEqual([
      {
        level: "ad",
        id: "21~31",
        name: null,
        adId: "31",
        adType: "RESPONSIVE_SEARCH_AD",
        campaignId: "11",
        campaignName: "Brand",
        channelType: null,
        adGroupId: "21",
        adGroupName: "Shoes",
        status: "ENABLED",
        budget: null,
      },
    ])
  })
})

describe("level metrics", () => {
  test("campaign with reach: message chats and unique users, ints parsed", async () => {
    stream([
      {
        campaign: { id: "11", name: "Brand", advertisingChannelType: "SEARCH" },
        customer: { currencyCode: "VND", timeZone: "Asia/Ho_Chi_Minh" },
        metrics: {
          costMicros: "12500000",
          impressions: "1000",
          clicks: "40",
          conversions: 3.5,
          conversionsValue: 70,
          allConversions: 5,
          messageChats: "7",
          uniqueUsers: "800",
        },
      },
    ])

    const read = await getLevelMetrics(credentials, CUSTOMER, {
      level: "campaign",
      range,
      withReach: true,
    })

    expect(sentQuery()).toBe(
      "SELECT campaign.id, campaign.name, campaign.advertising_channel_type, customer.currency_code, customer.time_zone, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, metrics.all_conversions, metrics.message_chats, metrics.unique_users FROM campaign WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' LIMIT 10001",
    )
    expect(read).toEqual({
      currencyCode: "VND",
      timeZone: "Asia/Ho_Chi_Minh",
      rows: [
        expect.objectContaining({
          id: "11",
          costMicros: 12_500_000,
          impressions: 1000,
          clicks: 40,
          conversions: 3.5,
          conversionsValue: 70,
          allConversions: 5,
          messageChats: 7,
          uniqueUsers: 800,
        }),
      ],
    })
  })

  test("campaign without reach asks no unique users", async () => {
    stream([])

    const read = await getLevelMetrics(credentials, CUSTOMER, {
      level: "campaign",
      range,
      withReach: false,
    })

    expect(sentQuery()).not.toContain("metrics.unique_users")
    expect(read).toEqual({ currencyCode: null, timeZone: null, rows: [] })
  })

  test("ad group: message chats, never unique users", async () => {
    stream([
      {
        adGroup: { id: "21", name: "Shoes" },
        campaign: { id: "11", name: "Brand" },
        metrics: { costMicros: "1000000" },
      },
    ])

    const read = await getLevelMetrics(credentials, CUSTOMER, {
      level: "adGroup",
      range,
      withReach: true,
    })

    expect(sentQuery()).toBe(
      "SELECT ad_group.id, ad_group.name, campaign.id, campaign.name, customer.currency_code, customer.time_zone, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, metrics.all_conversions, metrics.message_chats FROM ad_group WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' LIMIT 10001",
    )
    // Google leaves zero metrics out: they read as 0.
    expect(read.rows[0]).toMatchObject({
      costMicros: 1_000_000,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      messageChats: 0,
      uniqueUsers: null,
    })
  })

  test("ad: no message chats (Google has none per ad)", async () => {
    stream([
      {
        adGroupAd: { ad: { id: "31", name: "Video A", type: "VIDEO_AD" } },
        adGroup: { id: "21" },
        campaign: { id: "11" },
        metrics: { costMicros: "1000000", clicks: "2" },
      },
    ])

    const read = await getLevelMetrics(credentials, CUSTOMER, {
      level: "ad",
      range,
      withReach: true,
    })

    expect(sentQuery()).toBe(
      "SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group.id, ad_group.name, campaign.id, campaign.name, customer.currency_code, customer.time_zone, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, metrics.all_conversions FROM ad_group_ad WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' LIMIT 10001",
    )
    expect(read.rows[0]).toMatchObject({
      id: "21~31",
      name: "Video A",
      messageChats: null,
      uniqueUsers: null,
    })
  })

  test("a range that is not two plain dates never reaches GAQL", async () => {
    await expect(
      getLevelMetrics(credentials, CUSTOMER, {
        level: "campaign",
        range: { from: "2026-12-01' OR 1=1", to: "2026-12-07" },
        withReach: false,
      }),
    ).rejects.toThrow("Report range must be YYYY-MM-DD dates")
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

describe("level purchases", () => {
  test.each([
    [
      "campaign",
      { campaign: { id: "11" } },
      "11",
      "SELECT campaign.id, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' AND segments.conversion_action_category = 'PURCHASE' LIMIT 10001",
    ],
    [
      "adGroup",
      { adGroup: { id: "21" } },
      "21",
      "SELECT ad_group.id, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM ad_group WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' AND segments.conversion_action_category = 'PURCHASE' LIMIT 10001",
    ],
    [
      "ad",
      { adGroupAd: { ad: { id: "31" } }, adGroup: { id: "21" } },
      "21~31",
      "SELECT ad_group_ad.ad.id, ad_group.id, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM ad_group_ad WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' AND segments.conversion_action_category = 'PURCHASE' LIMIT 10001",
    ],
  ] as const)("%s", async (level, row, id, query) => {
    stream([
      {
        ...row,
        segments: { conversionActionCategory: "PURCHASE" },
        metrics: { conversions: 2, conversionsValue: 40 },
      },
    ])

    const rows = await getLevelPurchases(credentials, CUSTOMER, {
      level,
      range,
    })

    expect(sentQuery()).toBe(query)
    expect(rows).toEqual([{ id, conversions: 2, conversionsValue: 40 }])
  })
})

describe("inventory entities: campaign dates", () => {
  test("a campaign asks for its start and end date-time and returns them as Google sends them; an empty end is none", async () => {
    stream([
      {
        campaign: {
          id: "11",
          name: "Brand",
          status: "ENABLED",
          advertisingChannelType: "SEARCH",
          startDateTime: "2026-12-01 00:00:00",
          endDateTime: "2026-12-31 23:59:59",
        },
        campaignBudget: { id: "900", amountMicros: "50000000" },
      },
      {
        campaign: {
          id: "12",
          name: "Always on",
          status: "ENABLED",
          advertisingChannelType: "SEARCH",
          startDateTime: "2026-11-01 00:00:00",
          endDateTime: "",
        },
      },
    ])

    const entities = await getInventoryEntities(
      credentials,
      CUSTOMER,
      "campaign",
    )

    expect(sentQuery()).toContain(
      "campaign.start_date_time, campaign.end_date_time",
    )
    expect(
      entities.map(({ startDateTime, endDateTime }) => ({
        startDateTime,
        endDateTime,
      })),
    ).toEqual([
      {
        startDateTime: "2026-12-01 00:00:00",
        endDateTime: "2026-12-31 23:59:59",
      },
      { startDateTime: "2026-11-01 00:00:00", endDateTime: null },
    ])
  })
})

describe("insight rows", () => {
  test("daily: one request per window, ad level, keyed adGroupId~adId, absent hour is null", async () => {
    stream([
      {
        adGroup: { id: "g1" },
        adGroupAd: { ad: { id: "a1" } },
        segments: { date: "2026-12-01" },
        metrics: { costMicros: "1500000", impressions: "10", clicks: "2" },
      },
    ])

    const rows = await getInsightRows(credentials, CUSTOMER, {
      grain: "daily",
      range,
    })

    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(sentQuery()).toBe(
      "SELECT ad_group.id, ad_group_ad.ad.id, segments.date, customer.currency_code, customer.time_zone, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, metrics.all_conversions FROM ad_group_ad WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-07' LIMIT 10001",
    )
    expect(rows).toEqual([
      {
        entityKey: "g1~a1",
        date: "2026-12-01",
        hour: null,
        costMicros: 1_500_000,
        impressions: 10,
        clicks: 2,
        conversions: 0,
        conversionsValue: 0,
        allConversions: 0,
      },
    ])
  })

  test("hourly: ad group level with the hour; Google leaves hour 0 out", async () => {
    stream([
      { adGroup: { id: "g1" }, segments: { date: "2026-12-01", hour: 13 } },
      { adGroup: { id: "g1" }, segments: { date: "2026-12-01" } },
    ])

    const rows = await getInsightRows(credentials, CUSTOMER, {
      grain: "hourly",
      range,
    })

    expect(sentQuery()).toContain("segments.hour")
    expect(sentQuery()).toContain("FROM ad_group WHERE")
    expect(rows.map((row) => [row.entityKey, row.hour])).toEqual([
      ["g1", 13],
      ["g1", 0],
    ])
  })

  test("a range that is not plain dates never reaches GAQL", async () => {
    await expect(
      getInsightRows(credentials, CUSTOMER, {
        grain: "daily",
        range: { from: "2026-12-01", to: "x' OR 1=1" },
      }),
    ).rejects.toThrow()
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

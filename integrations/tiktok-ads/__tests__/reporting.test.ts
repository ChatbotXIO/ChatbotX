import { server } from "@chatbotx.io/vitest-config/msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  classifyTiktokAdsFailure,
  getAdvertiserInfo,
  listAdGroupsPage,
  listAdsPage,
  listCampaignsPage,
  listSmartPlusAdsByIds,
  readReportPage,
  TiktokAdsException,
} from "../src"

// A fake TikTok Business API (v1.3) answering as its docs show: the exact
// query of each request is asserted, answers come back as documented.

const BASE = "https://business-api.tiktok.com/open_api/v1.3"
const TOKEN = "tok-1"

type Seen = { query: Record<string, string>; token: string | null }

const capture = (path: string, answer: (seen: Seen) => Response) => {
  const seen: Seen[] = []
  server.use(
    http.get(`${BASE}/${path}/`, ({ request }) => {
      const url = new URL(request.url)
      const entry = {
        query: Object.fromEntries(url.searchParams.entries()),
        token: request.headers.get("Access-Token"),
      }
      seen.push(entry)
      return answer(entry)
    }),
  )
  return seen
}

const ok = (data: unknown, headers?: Record<string, string>) =>
  HttpResponse.json(
    { code: 0, message: "OK", request_id: "r", data },
    {
      headers,
    },
  )

const METRICS = [
  "spend",
  "impressions",
  "reach",
  "clicks",
  "complete_payment",
  "total_complete_payment_rate",
  "comments",
  "messaging_total_conversation_tiktok_direct_message",
  "messaging_total_conversation_instant_messaging_app",
]

const parsed = (query: Record<string, string>) => ({
  ...query,
  dimensions: JSON.parse(query.dimensions ?? "null"),
  metrics: JSON.parse(query.metrics ?? "null"),
  filtering: JSON.parse(query.filtering ?? "null"),
})

describe("readReportPage", () => {
  test.each([
    {
      level: "campaign" as const,
      dataLevel: "AUCTION_CAMPAIGN",
      dimension: "campaign_id",
      status: "campaign_status",
      attributes: ["campaign_name"],
    },
    {
      level: "adGroup" as const,
      dataLevel: "AUCTION_ADGROUP",
      dimension: "adgroup_id",
      status: "adgroup_status",
      attributes: ["campaign_id", "campaign_name", "adgroup_name"],
    },
    {
      level: "ad" as const,
      dataLevel: "AUCTION_AD",
      dimension: "ad_id",
      status: "ad_status",
      attributes: [
        "campaign_id",
        "campaign_name",
        "adgroup_id",
        "adgroup_name",
        "ad_name",
      ],
    },
  ])("asks the $level level with STATUS_ALL and the token in a header", async (row) => {
    const seen = capture("report/integrated/get", () =>
      ok({ list: [], page_info: { page: 1, total_page: 0 } }),
    )
    await readReportPage(TOKEN, {
      advertiserId: "700",
      level: row.level,
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      page: 2,
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.token).toBe(TOKEN)
    expect(parsed(seen[0]?.query ?? {})).toEqual({
      advertiser_id: "700",
      service_type: "AUCTION",
      report_type: "BASIC",
      data_level: row.dataLevel,
      dimensions: [row.dimension],
      metrics: [...row.attributes, ...METRICS],
      filtering: [
        {
          field_name: row.status,
          filter_type: "IN",
          filter_value: '["STATUS_ALL"]',
        },
      ],
      start_date: "2026-12-01",
      end_date: "2026-12-07",
      page: "2",
      page_size: "1000",
    })
  })

  test("a campaign filter is a JSON list text, next to the status filter", async () => {
    const seen = capture("report/integrated/get", () =>
      ok({ list: [], page_info: { page: 1, total_page: 0 } }),
    )
    await readReportPage(TOKEN, {
      advertiserId: "700",
      level: "ad",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      campaignIds: ["1", "2"],
      page: 1,
    })
    expect(parsed(seen[0]?.query ?? {}).filtering).toEqual([
      {
        field_name: "ad_status",
        filter_type: "IN",
        filter_value: '["STATUS_ALL"]',
      },
      {
        field_name: "campaign_ids",
        filter_type: "IN",
        filter_value: '["1","2"]',
      },
    ])
  })

  test("parses string metrics, '-' as unknown, and names the parents", async () => {
    capture("report/integrated/get", () =>
      ok({
        list: [
          {
            dimensions: { ad_id: "9001" },
            metrics: {
              campaign_id: "11",
              campaign_name: "Spring",
              adgroup_id: "22",
              adgroup_name: "VN",
              ad_name: "Video A",
              spend: "14.68",
              impressions: "1079",
              reach: "800",
              clicks: "40",
              complete_payment: "3",
              total_complete_payment_rate: "120.50",
              comments: "-",
              messaging_total_conversation_tiktok_direct_message: "5",
              messaging_total_conversation_instant_messaging_app: "2",
            },
          },
        ],
        page_info: { page: 1, total_page: 1 },
      }),
    )
    const page = await readReportPage(TOKEN, {
      advertiserId: "700",
      level: "ad",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      page: 1,
    })
    expect(page).toEqual({
      truncated: false,
      totalPage: 1,
      rows: [
        {
          id: "9001",
          campaignId: "11",
          campaignName: "Spring",
          adGroupId: "22",
          adGroupName: "VN",
          adName: "Video A",
          metrics: {
            spend: 14.68,
            impressions: 1079,
            reach: 800,
            clicks: 40,
            websitePurchases: 3,
            websitePurchaseValue: 120.5,
            comments: null,
            directMessageConversations: 5,
            messagingAppConversations: 2,
          },
        },
      ],
    })
  })

  test("the X-Tt-Ads-Throttle header marks the page as cut to 20,000 ads", async () => {
    capture("report/integrated/get", () =>
      ok(
        { list: [], page_info: { page: 1, total_page: 1 } },
        {
          "X-Tt-Ads-Throttle":
            "Number of ad ids is equal or more than 20k, only return the top 20k id's results, sorting by create time desc order.",
        },
      ),
    )
    const page = await readReportPage(TOKEN, {
      advertiserId: "700",
      level: "campaign",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      page: 1,
    })
    expect(page.truncated).toBe(true)
  })

  test("40100 on HTTP 200 is an app throttle answer", async () => {
    capture("report/integrated/get", () =>
      HttpResponse.json({ code: 40_100, message: "Too many", request_id: "r" }),
    )
    const error = await readReportPage(TOKEN, {
      advertiserId: "700",
      level: "campaign",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      page: 1,
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(TiktokAdsException)
    expect(classifyTiktokAdsFailure(error)).toBe("appThrottled")
  })
})

describe("classifyTiktokAdsFailure", () => {
  test.each([
    [40_100, "appThrottled"],
    [40_016, "appThrottled"],
    [40_002, "requestInvalid"],
    [40_133, "advertiserThrottled"],
    [40_105, "tokenInvalid"],
    [40_102, "tokenInvalid"],
    [40_001, "advertiserDenied"],
    [40_300, "advertiserDenied"],
    [40_999, undefined],
  ])("code %i is %s", (code, kind) => {
    expect(classifyTiktokAdsFailure(new TiktokAdsException("x", code))).toBe(
      kind,
    )
  })
})

describe("advertiser and entity reads", () => {
  test("advertiser info asks for currency and timezone", async () => {
    const seen = capture("advertiser/info", () =>
      ok({
        list: [
          {
            advertiser_id: "700",
            name: "Shop",
            currency: "VND",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      }),
    )
    const info = await getAdvertiserInfo(TOKEN, ["700"])
    expect(JSON.parse(seen[0]?.query.advertiser_ids ?? "")).toEqual(["700"])
    expect(JSON.parse(seen[0]?.query.fields ?? "")).toEqual([
      "advertiser_id",
      "name",
      "currency",
      "timezone",
      "status",
    ])
    expect(info).toEqual([
      {
        advertiserId: "700",
        name: "Shop",
        currency: "VND",
        timezone: "Asia/Ho_Chi_Minh",
        status: null,
      },
    ])
  })

  test("ads keep the creative id and its Upgraded Smart+ ad id", async () => {
    const seen = capture("ad/get", () =>
      ok({
        list: [
          {
            ad_id: "c1",
            smart_plus_ad_id: "v2-1",
            ad_name: "Creative 1",
            campaign_id: "11",
            adgroup_id: "22",
            campaign_automation_type: "UPGRADED_SMART_PLUS_CREATIVE",
            operation_status: "ENABLE",
          },
          { ad_id: "m1", ad_id_v2: "m1", ad_name: "Manual", campaign_id: "12" },
        ],
        page_info: { page: 1, total_page: 3 },
      }),
    )
    const page = await listAdsPage(TOKEN, "700", 1)
    expect(JSON.parse(seen[0]?.query.filtering ?? "")).toEqual({
      primary_status: "STATUS_ALL",
    })
    expect(page.totalPage).toBe(3)
    expect(page.items[0]).toMatchObject({
      adId: "c1",
      smartPlusAdId: "v2-1",
      adIdV2: null,
      automationType: "UPGRADED_SMART_PLUS_CREATIVE",
    })
    expect(page.items[1]).toMatchObject({ adId: "m1", adIdV2: "m1" })
  })

  test("Upgraded Smart+ ads' own name and switch come from /smart_plus/ad/get/ in one call", async () => {
    const seen = capture("smart_plus/ad/get", () =>
      ok({
        list: [
          {
            smart_plus_ad_id: "v2-1",
            ad_name: "The ad",
            operation_status: "DISABLE",
            secondary_status: "STATUS_DELETE",
          },
        ],
        page_info: { page: 1, total_page: 1 },
      }),
    )
    expect(await listSmartPlusAdsByIds(TOKEN, "700", ["v2-1"])).toEqual([
      {
        smartPlusAdId: "v2-1",
        name: "The ad",
        operationStatus: "DISABLE",
        secondaryStatus: "STATUS_DELETE",
      },
    ])
    expect(JSON.parse(seen[0]?.query.filtering ?? "")).toEqual({
      smart_plus_ad_ids: ["v2-1"],
      primary_status: "STATUS_ALL",
    })
  })

  test("campaigns and ad groups carry budget mode and switch; ad groups include deleted ones", async () => {
    const campaigns = capture("campaign/get", () =>
      ok({
        list: [
          {
            campaign_id: "11",
            campaign_name: "Spring",
            operation_status: "ENABLE",
            secondary_status: "CAMPAIGN_STATUS_DELETE",
            campaign_automation_type: "UPGRADED_SMART_PLUS",
            budget_mode: "BUDGET_MODE_TOTAL",
            budget: 500,
          },
        ],
        page_info: { page: 1, total_page: 1 },
      }),
    )
    const adGroups = capture("adgroup/get", () =>
      ok({
        list: [
          {
            adgroup_id: "22",
            adgroup_name: "VN",
            campaign_id: "11",
            budget_mode: "BUDGET_MODE_INFINITE",
            budget: 0,
          },
        ],
        page_info: { page: 1, total_page: 1 },
      }),
    )
    expect((await listCampaignsPage(TOKEN, "700", 1)).items).toEqual([
      {
        id: "11",
        name: "Spring",
        operationStatus: "ENABLE",
        secondaryStatus: "CAMPAIGN_STATUS_DELETE",
        automationType: "UPGRADED_SMART_PLUS",
        objectiveType: null,
        budget: { mode: "BUDGET_MODE_TOTAL", amount: 500 },
      },
    ])
    expect((await listAdGroupsPage(TOKEN, "700", 1)).items[0]).toMatchObject({
      id: "22",
      campaignId: "11",
    })
    expect(JSON.parse(adGroups[0]?.query.filtering ?? "")).toEqual({
      primary_status: "STATUS_ALL",
    })
    expect(JSON.parse(campaigns[0]?.query.filtering ?? "")).toEqual({
      primary_status: "STATUS_ALL",
    })
  })
})

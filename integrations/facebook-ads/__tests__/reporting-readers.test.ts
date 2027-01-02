import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { listReportingAdAccounts } from "../src/apis/ad-accounts"
import {
  listAccountAdSets,
  listAccountCampaigns,
  metaCurrencyDecimals,
  metaMajorToMinor,
  metaMinorToMajor,
} from "../src/apis/ad-entities"
import {
  CREATIVE_DETAILS_FIELD,
  listAccountAds,
  listAdsByIds,
} from "../src/apis/ads"
import {
  getAccountInsights,
  getAdInsights,
  getAdSetInsights,
  getCampaignInsights,
  getCompleteAdInsights,
} from "../src/apis/insights"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException, GraphReadStoppedError } from "../src/exception"
import {
  ALL_ADS_EFFECTIVE_STATUSES,
  ID_LOOKUP_EFFECTIVE_STATUSES,
  MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
} from "../src/messaging-ads/constants"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`
const range = { since: "2026-08-01", until: "2026-08-10" }
const input = { accessToken: "T", adAccountId: "act_9", ...range }

describe("getCompleteAdInsights", () => {
  test("reads ad-level rows with the full field set and null for missing reach/conversations", async () => {
    let params: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        params = new URL(request.url).searchParams
        return HttpResponse.json({
          data: [
            {
              ad_id: "1",
              campaign_id: "c1",
              adset_id: "s1",
              spend: "5",
              reach: "90",
              actions: [
                {
                  action_type: MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
                  value: "3",
                },
              ],
            },
            { ad_id: "2", spend: "1" },
          ],
        })
      }),
    )

    const { data, truncated } = await getCompleteAdInsights(input)

    expect(truncated).toBe(false)
    expect(params?.get("level")).toBe("ad")
    expect(params?.get("fields")).toContain("adset_name")
    expect(data[0]).toMatchObject({
      campaign_id: "c1",
      spend: 5,
      reach: 90,
      conversationsStarted: 3,
    })
    expect(data[1]).toMatchObject({
      reach: null,
      conversationsStarted: null,
      ctr: null,
    })
  })

  test("stops at maxRows + 1 and flags truncated", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/insights`, () => {
        calls++
        return HttpResponse.json({
          data: [{ ad_id: "a" }, { ad_id: "b" }],
          paging: { cursors: { after: "c" }, next: "https://x/next" },
        })
      }),
    )

    const { data, truncated } = await getCompleteAdInsights({
      ...input,
      maxRows: 3,
    })

    expect(truncated).toBe(true)
    expect(data).toHaveLength(3)
    expect(calls).toBe(2)
  })
})

const METRIC_FIELDS =
  "account_currency,spend,impressions,reach,frequency,clicks,ctr,cpc,cpm,inline_link_clicks,inline_link_click_ctr,cost_per_inline_link_click,actions,action_values,purchase_roas"

describe("level insights", () => {
  const capture = () => {
    const seen: URLSearchParams[] = []
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        seen.push(new URL(request.url).searchParams)
        return HttpResponse.json({ data: [] })
      }),
    )
    return seen
  }

  test.each([
    ["campaign", getCampaignInsights, "campaign_id,campaign_name"],
    [
      "adset",
      getAdSetInsights,
      "campaign_id,campaign_name,adset_id,adset_name",
    ],
    [
      "ad",
      getCompleteAdInsights,
      "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name",
    ],
  ] as const)("level=%s asks for its identity and the full metric set over the whole range", async (level, read, identity) => {
    const seen = capture()

    await read(input)

    expect(seen).toHaveLength(1)
    const params = seen[0]
    expect(params?.get("level")).toBe(level)
    expect(params?.get("fields")).toBe(`${identity},${METRIC_FIELDS}`)
    expect(params?.get("time_range")).toBe(JSON.stringify(range))
    expect(params?.has("time_increment")).toBe(false)
  })

  test("reads each metric from its one action type; missing stays null, zero stays zero", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json({
          data: [
            {
              campaign_id: "c1",
              spend: "20",
              clicks: "9",
              reach: "100",
              frequency: "1.5",
              inline_link_clicks: "4",
              inline_link_click_ctr: "0.4",
              cost_per_inline_link_click: "5",
              actions: [
                { action_type: "purchase", value: "7" },
                { action_type: "omni_purchase", value: "3" },
                {
                  action_type: "offsite_conversion.fb_pixel_purchase",
                  value: "3",
                },
                { action_type: "lead", value: "0" },
                {
                  action_type: "onsite_conversion.messaging_first_reply",
                  value: "6",
                },
                {
                  action_type: MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
                  value: "8",
                },
              ],
              action_values: [
                { action_type: "purchase", value: "700" },
                { action_type: "omni_purchase", value: "300" },
              ],
              purchase_roas: [
                { action_type: "omni_purchase", value: "15" },
                { action_type: "purchase", value: "35" },
              ],
            },
            { campaign_id: "c2", spend: "0" },
          ],
        }),
      ),
    )

    const { data } = await getCampaignInsights(input)

    expect(data[0]).toMatchObject({
      clicks: 9,
      reach: 100,
      frequency: 1.5,
      linkClicks: 4,
      linkCtr: 0.4,
      linkCpc: 5,
      purchases: 3,
      purchaseValue: 300,
      purchaseRoas: 15,
      leads: 0,
      newMessagingConversations: 6,
      conversationsStarted: 8,
      comments: null,
    })
    expect(data[0]).not.toHaveProperty("actions")
    expect(data[1]).toMatchObject({
      spend: 0,
      clicks: 0,
      reach: null,
      frequency: null,
      linkClicks: null,
      linkCtr: null,
      linkCpc: null,
      purchases: null,
      purchaseValue: null,
      purchaseRoas: null,
      leads: null,
      newMessagingConversations: null,
      conversationsStarted: null,
    })
  })
})

describe("campaign and ad set inventory", () => {
  test("campaigns: one paged read with the status, issues and budget fields, no status filter", async () => {
    let params: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/act_9/campaigns`, ({ request }) => {
        params = new URL(request.url).searchParams
        return HttpResponse.json({
          data: [
            {
              id: "c1",
              name: "C",
              status: "ACTIVE",
              effective_status: "WITH_ISSUES",
              issues_info: [{ error_code: 1, error_summary: "Payment" }],
              daily_budget: "5000",
              budget_remaining: "1200",
              spend_cap: "250000",
              bid_strategy: "COST_CAP",
            },
            {
              id: "c2",
              daily_budget: "0",
              lifetime_budget: "90000",
              spend_cap: "0",
            },
            { id: "c3" },
          ],
        })
      }),
    )

    const { data } = await listAccountCampaigns({
      accessToken: "T",
      adAccountId: "act_9",
    })

    expect(params?.get("fields")).toBe(
      "id,name,status,effective_status,issues_info,daily_budget,lifetime_budget,budget_remaining,spend_cap,bid_strategy",
    )
    expect(params?.has("effective_status")).toBe(false)
    expect(data).toEqual([
      {
        id: "c1",
        name: "C",
        configuredStatus: "ACTIVE",
        effectiveStatus: "WITH_ISSUES",
        issues: [{ code: "1", summary: "Payment", message: null }],
        budget: { period: "daily", amountMinor: 5000, remainingMinor: 1200 },
        spendCapMinor: 250_000,
        bidStrategy: "COST_CAP",
      },
      expect.objectContaining({
        id: "c2",
        budget: {
          period: "lifetime",
          amountMinor: 90_000,
          remainingMinor: null,
        },
        // A zero cap is "no cap", never a cap of zero.
        spendCapMinor: null,
      }),
      expect.objectContaining({
        id: "c3",
        budget: null,
        issues: [],
        spendCapMinor: null,
        bidStrategy: null,
      }),
    ])
  })

  test("ad sets carry their campaign and schedule", async () => {
    let fields: string | null = null
    server.use(
      http.get(`${BASE}/act_9/adsets`, ({ request }) => {
        fields = new URL(request.url).searchParams.get("fields")
        return HttpResponse.json({
          data: [
            {
              id: "s1",
              campaign_id: "c1",
              start_time: "2026-08-01T00:00:00+0700",
              bid_amount: "450",
              bid_strategy: "LOWEST_COST_WITH_BID_CAP",
              issues_info: "unexpected",
            },
          ],
        })
      }),
    )

    const { data } = await listAccountAdSets({
      accessToken: "T",
      adAccountId: "act_9",
    })

    expect(fields).toBe(
      "id,name,campaign_id,status,effective_status,issues_info,daily_budget,lifetime_budget,budget_remaining,start_time,end_time,bid_amount,bid_strategy",
    )
    expect(data[0]).toMatchObject({
      id: "s1",
      campaignId: "c1",
      startTime: "2026-08-01T00:00:00+0700",
      endTime: null,
      bidAmountMinor: 450,
      bidStrategy: "LOWEST_COST_WITH_BID_CAP",
      issues: [],
      budget: null,
    })
  })

  test("budget minor units follow Meta's currency offsets", () => {
    expect(metaMinorToMajor(5000, "USD")).toBe(50)
    expect(metaMinorToMajor(50_000, "VND")).toBe(50_000)
    expect(metaMinorToMajor(300, "twd")).toBe(300)
  })

  test("the allowed decimals are Meta's, not ISO's (TWD has two ISO decimals but offset 1)", () => {
    expect(metaCurrencyDecimals("USD")).toBe(2)
    expect(metaCurrencyDecimals("vnd")).toBe(0)
    expect(metaCurrencyDecimals("TWD")).toBe(0)
    expect(metaMajorToMinor("100.50", "TWD")).toBeNull()
  })

  test("a typed amount becomes minor units exactly, never rounded", () => {
    expect(metaMajorToMinor("50000", "VND")).toBe(50_000)
    expect(metaMajorToMinor("50000.0", "vnd")).toBe(50_000)
    expect(metaMajorToMinor("10", "USD")).toBe(1000)
    expect(metaMajorToMinor("10.5", "USD")).toBe(1050)
    expect(metaMajorToMinor("0.07", "USD")).toBe(7)
    expect(metaMajorToMinor("1.10", "USD")).toBe(110)
    expect(metaMajorToMinor("500", "JPY")).toBe(500)
    expect(metaMajorToMinor("50.5", "VND")).toBeNull()
    expect(metaMajorToMinor("10.005", "USD")).toBeNull()
    expect(metaMajorToMinor("ten", "USD")).toBeNull()
    expect(metaMajorToMinor("-5", "USD")).toBeNull()
    expect(metaMajorToMinor("99999999999999999999", "USD")).toBeNull()
  })
})

describe("getAccountInsights", () => {
  test("requests level=account, daily when asked, and keeps a missing action as null", async () => {
    let params: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        params = new URL(request.url).searchParams
        return HttpResponse.json({
          data: [{ spend: "2", date_start: "2026-08-01" }],
        })
      }),
    )

    const { data } = await getAccountInsights({ ...input, timeIncrement: 1 })

    expect(params?.get("level")).toBe("account")
    expect(params?.get("time_increment")).toBe("1")
    expect(params?.get("fields")).toContain("date_start")
    expect(data).toEqual([
      expect.objectContaining({
        spend: 2,
        date_start: "2026-08-01",
        reach: null,
        conversationsStarted: null,
      }),
    ])
  })
})

describe("legacy getAdInsights", () => {
  test("still returns arrays with missing numbers as 0", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json({ data: [{ ad_id: "1" }] }),
      ),
    )

    const rows = await getAdInsights(input)

    expect(rows).toEqual([{ ad_id: "1", spend: 0, impressions: 0, clicks: 0 }])
  })
})

describe("listReportingAdAccounts", () => {
  test("lists accounts in one paginated call with the reporting fields", async () => {
    let calls = 0
    let fields: string | null = null
    server.use(
      http.get(`${BASE}/me/adaccounts`, ({ request }) => {
        calls++
        fields = new URL(request.url).searchParams.get("fields")
        return HttpResponse.json({
          data: [
            {
              id: "act_1",
              currency: "USD",
              timezone_name: "UTC",
              account_status: 1,
            },
          ],
        })
      }),
    )

    const { data, truncated } = await listReportingAdAccounts("T")

    expect(calls).toBe(1)
    expect(fields).toBe("id,name,currency,timezone_name,account_status")
    expect(data).toHaveLength(1)
    expect(truncated).toBe(false)
  })

  test("flags truncated when more rows than the bound exist", async () => {
    server.use(
      http.get(`${BASE}/me/adaccounts`, () =>
        HttpResponse.json({
          data: [1, 2].map((n) => ({
            id: `act_${n}`,
            currency: "USD",
            timezone_name: "UTC",
            account_status: 1,
          })),
        }),
      ),
    )

    const { data, truncated } = await listReportingAdAccounts("T", {
      maxRows: 1,
    })

    expect(truncated).toBe(true)
    expect(data).toHaveLength(1)
  })
})

describe("listAccountAds", () => {
  test("filters out archived and deleted statuses and parses nested campaign/adset, status and review", async () => {
    let statuses: string[] = []
    let fields: string | null = null
    server.use(
      http.get(`${BASE}/act_9/ads`, ({ request }) => {
        statuses = JSON.parse(
          new URL(request.url).searchParams.get("effective_status") ?? "[]",
        )
        fields = new URL(request.url).searchParams.get("fields")
        return HttpResponse.json({
          data: [
            {
              id: "ad1",
              name: "A",
              status: "ACTIVE",
              effective_status: "DISAPPROVED",
              ad_review_feedback: { global: { Policy: "Why" } },
              campaign: { id: "c", name: "C" },
              adset: { id: "s" },
              creative: { id: "cr-1", name: "Summer", actor_id: "page-1" },
            },
            { id: "ad2", name: "B" },
          ],
        })
      }),
    )

    const { data, truncated } = await listAccountAds({
      accessToken: "T",
      adAccountId: "act_9",
    })

    expect(statuses).toEqual(
      ALL_ADS_EFFECTIVE_STATUSES.filter(
        (status) => status !== "ARCHIVED" && status !== "DELETED",
      ),
    )
    expect(fields).toBe(
      "id,name,status,effective_status,issues_info,ad_review_feedback,campaign{id,name},adset{id,name},creative{id,name,actor_id}",
    )
    expect(data[0]).toMatchObject({
      status: "ACTIVE",
      campaign: { id: "c" },
      adset: { id: "s" },
      issues_info: [],
      ad_review_feedback: [{ policy: "Policy", message: "Why" }],
      creative: { id: "cr-1", name: "Summer", actor_id: "page-1" },
    })
    expect(data[1]?.creative).toBeUndefined()
    expect(truncated).toBe(false)
  })
})

describe("listAdsByIds", () => {
  const lookup = { accessToken: "T", adAccountId: "act_9", adIds: ["1", "2"] }
  const captureRequest = () => {
    const seen: { fields: string | null; statuses: string[]; ids: string[] } = {
      fields: null,
      statuses: [],
      ids: [],
    }
    server.use(
      http.get(`${BASE}/act_9/ads`, ({ request }) => {
        const params = new URL(request.url).searchParams
        seen.fields = params.get("fields")
        seen.statuses = JSON.parse(params.get("effective_status") ?? "[]")
        seen.ids = JSON.parse(params.get("filtering") ?? "[]")[0]?.value ?? []
        return HttpResponse.json({
          data: [
            {
              id: "1",
              name: "A",
              creative: { id: "cr-1", name: "Summer", actor_id: "page-1" },
            },
            { id: "2", name: "B" },
          ],
        })
      }),
    )
    return seen
  }

  test.each([
    [
      "minimal fields for status and management reads",
      {},
      "id,name,status,effective_status",
    ],
    [
      "parents for a report of stored days",
      { withParents: true },
      "id,name,status,effective_status,campaign{id,name},adset{id,name}",
    ],
    [
      "the Page identity for a report",
      { withPageIdentity: true },
      "id,name,status,effective_status,creative{id,name,actor_id}",
    ],
    [
      "parents and the Page identity",
      { withParents: true, withPageIdentity: true },
      "id,name,status,effective_status,campaign{id,name},adset{id,name},creative{id,name,actor_id}",
    ],
  ])("requests %s", async (_name, options, fields) => {
    const seen = captureRequest()

    await listAdsByIds({ ...lookup, ...options })

    expect(seen.fields).toBe(fields)
  })

  test("names every status but DELETED, which Meta refuses on a filtered read (400, code 100, subcode 1815001)", async () => {
    const seen = captureRequest()

    await listAdsByIds(lookup)

    expect(seen.statuses).toEqual(ID_LOOKUP_EFFECTIVE_STATUSES)
    expect(seen.statuses).not.toContain("DELETED")
    expect(seen.statuses).toHaveLength(ALL_ADS_EFFECTIVE_STATUSES.length - 1)
    expect(seen.ids).toEqual(["1", "2"])
  })

  test("parses the creative's id, name and Page when present and leaves it absent otherwise", async () => {
    captureRequest()

    const ads = await listAdsByIds({ ...lookup, withPageIdentity: true })

    expect(ads[0]?.creative).toEqual({
      id: "cr-1",
      name: "Summer",
      actor_id: "page-1",
    })
    expect(ads[1]?.creative).toBeUndefined()
  })

  test("asks for the creative's content with the thumbnail size on the creative field itself, in this exact form", async () => {
    const seen = captureRequest()

    await listAdsByIds({ ...lookup, withCreativeDetails: true })

    // Meta accepts a thumbnail size as params of the edge or as `thumbnail_url.width()` and silently ignores both:
    // only the modifiers on `creative` change the image, so the string is pinned.
    expect(seen.fields).toBe(
      "id,name,status,effective_status,creative.thumbnail_width(320).thumbnail_height(320){id,name,body,title,image_url,thumbnail_url,video_id,object_type,object_story_spec,asset_feed_spec}",
    )
    expect(CREATIVE_DETAILS_FIELD).toContain("thumbnail_width(320)")
  })

  test("does not ask for the creative twice when the identity and the content are both wanted", async () => {
    const seen = captureRequest()

    await listAdsByIds({
      ...lookup,
      withPageIdentity: true,
      withCreativeDetails: true,
    })

    expect(seen.fields?.match(/creative/g)).toHaveLength(1)
    expect(seen.fields).toContain("creative.thumbnail_width(320)")
  })

  test("parses a creative's content and drops a spec in a shape it does not read instead of failing the lookup", async () => {
    server.use(
      http.get(`${BASE}/act_9/ads`, () =>
        HttpResponse.json({
          data: [
            {
              id: "1",
              creative: {
                id: "cr-1",
                body: "Hello",
                thumbnail_url: "https://cdn/t.jpg",
                object_type: "SHARE",
                object_story_spec: {
                  link_data: {
                    message: "Story",
                    picture: "https://cdn/p.jpg",
                    child_attachments: [{ picture: "https://cdn/c.jpg" }],
                  },
                },
                asset_feed_spec: { bodies: [{ text: "A" }] },
              },
            },
            {
              id: "2",
              creative: {
                id: "cr-2",
                object_story_spec: "not an object",
                asset_feed_spec: [1],
              },
            },
          ],
        }),
      ),
    )

    const ads = await listAdsByIds({ ...lookup, withCreativeDetails: true })

    expect(ads[0]?.creative).toMatchObject({
      body: "Hello",
      thumbnail_url: "https://cdn/t.jpg",
      object_story_spec: { link_data: { message: "Story" } },
      asset_feed_spec: { bodies: [{ text: "A" }] },
    })
    expect(ads[1]?.creative).toEqual({ id: "cr-2" })
  })

  test("announces every physical request to the attempt control (each id chunk) and stops when it refuses", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/ads`, () => {
        calls++
        return HttpResponse.json({ data: [] })
      }),
    )
    const adIds = Array.from({ length: 120 }, (_, i) => String(i + 1))
    let announced = 0
    const onAttempt = () => {
      announced++
      return announced === 3
        ? Promise.reject(new Error("refused"))
        : Promise.resolve()
    }

    await expect(
      listAdsByIds({
        ...lookup,
        adIds,
        attempts: { onAttempt, retryTransient: false },
      }),
    ).rejects.toThrow()

    // 120 ids are three chunks of 50: the third request is refused before it is sent.
    expect(announced).toBe(3)
    expect(calls).toBe(2)
  })

  test("returns fewer ads than asked when Meta leaves a deleted one out", async () => {
    server.use(
      http.get(`${BASE}/act_9/ads`, () =>
        HttpResponse.json({ data: [{ id: "1", name: "A" }] }),
      ),
    )

    await expect(listAdsByIds(lookup)).resolves.toHaveLength(1)
  })
})

describe("throttle handling", () => {
  test("a throttle answered with HTTP 429 is not retried and keeps the headers", async () => {
    let calls = 0
    const usage = JSON.stringify({
      "9": [
        { type: "ads_insights", estimated_time_to_regain_access: 1 },
        { type: "ads_insights", estimated_time_to_regain_access: 2 },
        { type: "ads_management", estimated_time_to_regain_access: 60 },
      ],
    })
    server.use(
      http.get(`${BASE}/act_9/insights`, () => {
        calls++
        return HttpResponse.json(
          {
            error: { code: 80_000, error_subcode: 2_446_079, message: "limit" },
          },
          {
            status: 429,
            headers: {
              "X-Business-Use-Case-Usage": usage,
            },
          },
        )
      }),
    )

    const error = await getCompleteAdInsights({
      ...input,
      shouldStop: () => Promise.resolve(false),
    }).catch((caught: unknown) => caught)

    expect(calls).toBe(1)
    expect(error).toBeInstanceOf(FacebookAdsException)
    const exception = error as FacebookAdsException
    expect(exception.retryAfterSeconds).toBe(120)
  })

  test("without the header there is no retryAfterSeconds", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json(
          { error: { code: 4, message: "app" } },
          { status: 400 },
        ),
      ),
    )

    const error = (await getCompleteAdInsights(input).catch(
      (caught: unknown) => caught,
    )) as FacebookAdsException

    expect(error.retryAfterSeconds).toBeUndefined()
  })
})

describe("shouldStop between requests", () => {
  /** True from the n-th ask on: the gate opened while the read was paging. */
  const stopFrom = (n: number) => {
    let asked = 0
    return () => Promise.resolve(++asked >= n)
  }

  test("a paged insights read stops before the next page and returns nothing partial", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/insights`, () => {
        calls++
        return HttpResponse.json({
          data: [{ ad_id: "a" }],
          paging: { cursors: { after: "c" }, next: "https://x/next" },
        })
      }),
    )

    await expect(
      getCompleteAdInsights({ ...input, shouldStop: stopFrom(2) }),
    ).rejects.toBeInstanceOf(GraphReadStoppedError)
    expect(calls).toBe(1)
  })

  test("a batched ad lookup stops before the next id chunk", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/ads`, () => {
        calls++
        return HttpResponse.json({ data: [] })
      }),
    )
    const adIds = Array.from({ length: 400 }, (_, i) => String(i + 1))

    await expect(
      listAdsByIds({
        accessToken: "T",
        adAccountId: "act_9",
        adIds,
        shouldStop: stopFrom(2),
      }),
    ).rejects.toBeInstanceOf(GraphReadStoppedError)
    expect(calls).toBe(1)
  })

  test("the me/adaccounts list stops before the next page when the gate opens after page 1", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/me/adaccounts`, () => {
        calls++
        return HttpResponse.json({
          data: [],
          paging: { cursors: { after: "c" }, next: "https://x/next" },
        })
      }),
    )

    await expect(
      listReportingAdAccounts("T", { shouldStop: stopFrom(2) }),
    ).rejects.toBeInstanceOf(GraphReadStoppedError)
    expect(calls).toBe(1)
  })

  test("a read that is never stopped is unchanged", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json({ data: [{ ad_id: "a" }] }),
      ),
    )

    const { data } = await getCompleteAdInsights({
      ...input,
      shouldStop: () => Promise.resolve(false),
    })

    expect(data).toHaveLength(1)
  })
})

describe("429 handling", () => {
  test("a read behind a throttle gate (`shouldStop`) does not retry a 429; without one it does", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/ads`, () => {
        calls += 1
        return calls === 1
          ? new HttpResponse(null, { status: 429 })
          : HttpResponse.json({ data: [{ id: "1", name: "A" }] })
      }),
    )
    const ads = { accessToken: "T", adAccountId: "act_9", adIds: ["1"] }

    await expect(
      listAdsByIds({ ...ads, shouldStop: () => Promise.resolve(false) }),
    ).rejects.toBeInstanceOf(FacebookAdsException)
    expect(calls).toBe(1)

    calls = 0
    await expect(listAdsByIds(ads)).resolves.toHaveLength(1)
    expect(calls).toBe(2)
  })
})

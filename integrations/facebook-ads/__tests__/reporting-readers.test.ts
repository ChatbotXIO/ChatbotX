import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { listReportingAdAccounts } from "../src/apis/ad-accounts"
import { listAccountAds, listAdsByIds } from "../src/apis/ads"
import {
  getAccountInsights,
  getAdInsights,
  getCompleteAdInsights,
} from "../src/apis/insights"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException, GraphReadStoppedError } from "../src/exception"
import {
  ALL_ADS_EFFECTIVE_STATUSES,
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
  test("filters out archived and deleted statuses and parses nested campaign/adset", async () => {
    let statuses: string[] = []
    server.use(
      http.get(`${BASE}/act_9/ads`, ({ request }) => {
        statuses = JSON.parse(
          new URL(request.url).searchParams.get("effective_status") ?? "[]",
        )
        return HttpResponse.json({
          data: [
            {
              id: "ad1",
              name: "A",
              effective_status: "ACTIVE",
              campaign: { id: "c", name: "C" },
              adset: { id: "s" },
            },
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
    expect(data[0]).toMatchObject({ campaign: { id: "c" }, adset: { id: "s" } })
    expect(truncated).toBe(false)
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

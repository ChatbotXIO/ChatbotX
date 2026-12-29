import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { getSyncAdInsights } from "../src/apis/insights"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException } from "../src/exception"
import { MESSAGING_CONVERSATION_STARTED_ACTION_TYPE } from "../src/messaging-ads/constants"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`
const input = {
  accessToken: "T",
  adAccountId: "act_9",
  since: "2026-08-01",
  until: "2026-08-07",
  grain: "daily",
} as const

const answerWith = (body: unknown, status = 200) =>
  server.use(
    http.get(`${BASE}/act_9/insights`, () =>
      HttpResponse.json(body as object, { status }),
    ),
  )

describe("getSyncAdInsights", () => {
  test("daily: asks for ad-level rows split by day and keeps money and fractions as the text Meta sent", async () => {
    let params: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        params = new URL(request.url).searchParams
        return HttpResponse.json({
          data: [
            {
              ad_id: "11",
              date_start: "2026-08-02",
              spend: "12.3400",
              impressions: "1500",
              clicks: "40",
              inline_link_clicks: "31",
              reach: "900",
              frequency: "1.6666",
              actions: [
                {
                  action_type: MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
                  value: "3",
                },
                { action_type: "lead", value: "2" },
                { action_type: "omni_purchase", value: "1" },
              ],
              action_values: [{ action_type: "omni_purchase", value: "99.50" }],
            },
          ],
        })
      }),
    )

    const { data, truncated } = await getSyncAdInsights(input)

    expect(params?.get("level")).toBe("ad")
    expect(params?.get("time_increment")).toBe("1")
    expect(params?.get("breakdowns")).toBeNull()
    expect(params?.get("time_range")).toBe(
      JSON.stringify({ since: "2026-08-01", until: "2026-08-07" }),
    )
    expect(params?.get("fields")).toContain("ad_id,date_start")
    expect(truncated).toBe(false)
    expect(data).toEqual([
      expect.objectContaining({
        adId: "11",
        localDate: "2026-08-02",
        localHour: null,
        spend: "12.3400",
        impressions: 1500,
        clicksAll: 40,
        linkClicks: 31,
        reach: 900,
        frequency: "1.6666",
        conversationsStarted: "3",
        leads: "2",
        purchases: "1",
        purchaseValue: "99.50",
        // No such action: not sent, never 0.
        newMessagingConversations: null,
        comments: null,
      }),
    ])
  })

  test("a metric Meta did not send stays null, an explicit 0 stays 0", async () => {
    answerWith({
      data: [{ ad_id: "11", date_start: "2026-08-02", impressions: "0" }],
    })
    const { data } = await getSyncAdInsights(input)
    expect(data[0]).toMatchObject({
      impressions: 0,
      spend: null,
      clicksAll: null,
      linkClicks: null,
    })
  })

  test("hourly: adds the hourly breakdown and reads the hour from the label", async () => {
    let params: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        params = new URL(request.url).searchParams
        return HttpResponse.json({
          data: [
            {
              ad_id: "11",
              date_start: "2026-08-02",
              hourly_stats_aggregated_by_advertiser_time_zone:
                "13:00:00 - 13:59:59",
              spend: "1",
            },
          ],
        })
      }),
    )
    const { data } = await getSyncAdInsights({ ...input, grain: "hourly" })
    expect(params?.get("breakdowns")).toBe(
      "hourly_stats_aggregated_by_advertiser_time_zone",
    )
    expect(data[0]).toMatchObject({ localDate: "2026-08-02", localHour: 13 })
  })

  test("hourly: a row without a readable hour label fails the read instead of guessing an hour", async () => {
    answerWith({
      data: [{ ad_id: "11", date_start: "2026-08-02", spend: "1" }],
    })
    await expect(
      getSyncAdInsights({ ...input, grain: "hourly" }),
    ).rejects.toBeInstanceOf(FacebookAdsException)
  })

  test("a number that is not a plain decimal fails the read, it is not rounded through a float", async () => {
    answerWith({
      data: [{ ad_id: "11", date_start: "2026-08-02", spend: "1e-7" }],
    })
    await expect(getSyncAdInsights(input)).rejects.toBeInstanceOf(
      FacebookAdsException,
    )
  })

  test("follows the cursor to the last page", async () => {
    let calls = 0
    server.use(
      http.get(`${BASE}/act_9/insights`, ({ request }) => {
        calls += 1
        const after = new URL(request.url).searchParams.get("after")
        return after
          ? HttpResponse.json({
              data: [{ ad_id: "2", date_start: "2026-08-02" }],
            })
          : HttpResponse.json({
              data: [{ ad_id: "1", date_start: "2026-08-02" }],
              paging: { cursors: { after: "c1" }, next: "https://x/next" },
            })
      }),
    )
    const { data, truncated } = await getSyncAdInsights(input)
    expect(calls).toBe(2)
    expect(data.map((row) => row.adId)).toEqual(["1", "2"])
    expect(truncated).toBe(false)
  })

  test("more rows than the bound is flagged truncated, not returned as the whole window", async () => {
    const page = (adId: string) => ({
      data: Array.from({ length: 499 }, () => ({
        ad_id: adId,
        date_start: "2026-08-02",
      })),
      paging: { cursors: { after: "c" }, next: "https://x/next" },
    })
    server.use(
      http.get(`${BASE}/act_9/insights`, () => HttpResponse.json(page("1"))),
    )
    const { truncated } = await getSyncAdInsights(input)
    expect(truncated).toBe(true)
  })

  test("Meta's too-much-data answer (code 100, subcode 1487534) surfaces with its code and subcode", async () => {
    answerWith(
      {
        error: {
          message: "Please reduce the amount of data you're asking for",
          code: 100,
          error_subcode: 1_487_534,
        },
      },
      400,
    )
    const error = await getSyncAdInsights(input).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(FacebookAdsException)
    expect(error).toMatchObject({ code: 100, subCode: 1_487_534 })
  })

  test("every physical request is announced to the attempt control first, and a refusal sends nothing", async () => {
    let requests = 0
    server.use(
      http.get(`${BASE}/act_9/insights`, () => {
        requests += 1
        return HttpResponse.json({ data: [] })
      }),
    )
    await expect(
      getSyncAdInsights({
        ...input,
        attempts: {
          retryTransient: false,
          onAttempt: () => Promise.reject(new Error("budget closed")),
        },
      }),
    ).rejects.toThrow("budget closed")
    expect(requests).toBe(0)
  })
})

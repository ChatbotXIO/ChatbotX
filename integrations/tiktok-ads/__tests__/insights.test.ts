import { server } from "@chatbotx.io/vitest-config/msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import { readInsightPage, TiktokAdsException } from "../src"

// The insight read is the basic report with a time dimension; answers are
// shaped as the docs show them (docs only, not checked on a real account).

const URL =
  "https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/"

const answer = (
  list: unknown[],
  headers?: Record<string, string>,
  totalPage = 1,
) =>
  HttpResponse.json(
    {
      code: 0,
      message: "OK",
      request_id: "r",
      data: { list, page_info: { page: 1, total_page: totalPage } },
    },
    { headers },
  )

const request = (grain: "daily" | "hourly") => ({
  advertiserId: "700",
  grain,
  startDate: "2026-12-01",
  endDate: "2026-12-01",
  page: 1,
})

const capture = (response: () => Response) => {
  const queries: Record<string, string>[] = []
  server.use(
    http.get(URL, ({ request: incoming }) => {
      queries.push(
        Object.fromEntries(new globalThis.URL(incoming.url).searchParams),
      )
      return response()
    }),
  )
  return queries
}

describe("readInsightPage", () => {
  test("daily asks ad level by ad and day, with reach", async () => {
    const queries = capture(() => answer([]))
    await readInsightPage("tok", request("daily"))
    const [query] = queries
    expect(JSON.parse(query?.dimensions ?? "null")).toEqual([
      "ad_id",
      "stat_time_day",
    ])
    expect(query?.data_level).toBe("AUCTION_AD")
    expect(JSON.parse(query?.metrics ?? "null")).toContain("reach")
    expect([query?.start_date, query?.end_date]).toEqual([
      "2026-12-01",
      "2026-12-01",
    ])
  })

  test("hourly asks by ad and hour and leaves reach out", async () => {
    const queries = capture(() => answer([]))
    await readInsightPage("tok", request("hourly"))
    const [query] = queries
    expect(JSON.parse(query?.dimensions ?? "null")).toEqual([
      "ad_id",
      "stat_time_hour",
    ])
    expect(JSON.parse(query?.metrics ?? "null")).not.toContain("reach")
  })

  test("maps a row to local date, hour and exact decimal text, no value as null", async () => {
    capture(() =>
      answer([
        {
          dimensions: { ad_id: "9", stat_time_hour: "2026-12-01 13:00:00" },
          metrics: {
            spend: "12.30",
            impressions: "1200",
            clicks: 0.1,
            complete_payment: "-",
            total_complete_payment_rate: "45.5",
          },
        },
      ]),
    )
    const page = await readInsightPage("tok", request("hourly"))
    expect(page.rows).toEqual([
      {
        adId: "9",
        localDate: "2026-12-01",
        localHour: 13,
        metrics: {
          spend: "12.30",
          impressions: "1200",
          reach: null,
          clicks: "0.1",
          purchases: null,
          purchaseValue: "45.5",
          comments: null,
          directMessageConversations: null,
          messagingAppConversations: null,
        },
      },
    ])
  })

  test("a daily row has no hour", async () => {
    capture(() =>
      answer([
        {
          dimensions: { ad_id: "9", stat_time_day: "2026-12-01 00:00:00" },
          metrics: { spend: "1" },
        },
      ]),
    )
    const page = await readInsightPage("tok", request("daily"))
    expect(page.rows[0]).toMatchObject({
      localDate: "2026-12-01",
      localHour: null,
    })
  })

  test("reports the page count and the 20,000-ad cut", async () => {
    capture(() => answer([], { "X-Tt-Ads-Throttle": "1" }, 3))
    const page = await readInsightPage("tok", request("daily"))
    expect(page).toMatchObject({ totalPage: 3, truncated: true })
  })

  test("a row without a readable time fails the page instead of being dropped", async () => {
    capture(() =>
      answer([{ dimensions: { ad_id: "9" }, metrics: { spend: "1" } }]),
    )
    await expect(
      readInsightPage("tok", request("daily")),
    ).rejects.toBeInstanceOf(TiktokAdsException)
  })
})

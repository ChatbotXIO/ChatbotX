import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { getBreakdownInsights } from "../src/apis/insights"
import { DEFAULT_API_VERSION } from "../src/constants"
import { MESSAGING_CONVERSATION_STARTED_ACTION_TYPE } from "../src/messaging-ads/constants"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`
const input = {
  accessToken: "T",
  adAccountId: "act_9",
  since: "2026-08-01",
  until: "2026-08-10",
  maxRows: 100,
}

const captureParams = () => {
  const seen: { params?: URLSearchParams } = {}
  server.use(
    http.get(`${BASE}/act_9/insights`, ({ request }) => {
      seen.params = new URL(request.url).searchParams
      return HttpResponse.json({ data: [] })
    }),
  )
  return seen
}

describe("getBreakdownInsights", () => {
  test.each([
    ["age", "age"],
    ["gender", "gender"],
    ["country", "country"],
    ["placement", "publisher_platform,platform_position"],
    ["device", "device_platform"],
  ] as const)("the %s dimension is Graph breakdowns=%s over the whole range", async (dimension, breakdowns) => {
    const seen = captureParams()
    await getBreakdownInsights({ ...input, dimension })
    expect(seen.params?.get("breakdowns")).toBe(breakdowns)
    expect(seen.params?.get("level")).toBe("account")
    expect(seen.params?.get("time_range")).toBe(
      JSON.stringify({ since: "2026-08-01", until: "2026-08-10" }),
    )
    expect(seen.params?.has("time_increment")).toBe(false)
    expect(seen.params?.has("filtering")).toBe(false)
    expect(seen.params?.get("fields")).toContain("reach")
    expect(seen.params?.get("fields")).not.toContain("age")
    expect(seen.params?.get("fields")).not.toContain("publisher_platform")
  })

  test.each([
    ["campaign", "campaign", "campaign.id"],
    ["adSet", "adset", "adset.id"],
    ["ad", "ad", "ad.id"],
  ] as const)("an object of level %s is read at its own level, filtered to its id", async (level, graphLevel, field) => {
    const seen = captureParams()
    await getBreakdownInsights({
      ...input,
      dimension: "age",
      object: { level, id: "555" },
    })
    expect(seen.params?.get("level")).toBe(graphLevel)
    expect(JSON.parse(seen.params?.get("filtering") ?? "[]")).toEqual([
      { field, operator: "IN", value: ["555"] },
    ])
  })

  test("rows keep exact spend text and null for what Meta did not send", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json({
          data: [
            {
              account_currency: "USD",
              age: "25-34",
              spend: "12.50",
              impressions: "1000",
              reach: "800",
              clicks: "40",
              actions: [
                {
                  action_type: MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
                  value: "3",
                },
              ],
            },
            { age: "35-44", spend: "1" },
          ],
        }),
      ),
    )
    const { data, truncated } = await getBreakdownInsights({
      ...input,
      dimension: "age",
    })
    expect(truncated).toBe(false)
    expect(data[0]).toMatchObject({
      currency: "USD",
      age: "25-34",
      spend: "12.50",
      impressions: 1000,
      reach: 800,
      conversationsStarted: 3,
      leads: null,
    })
    expect(data[1]).toMatchObject({
      reach: null,
      impressions: null,
      clicks: null,
      conversationsStarted: null,
    })
  })

  test("more rows than the bound is truncated", async () => {
    server.use(
      http.get(`${BASE}/act_9/insights`, () =>
        HttpResponse.json({
          data: [{ age: "1" }, { age: "2" }, { age: "3" }],
        }),
      ),
    )
    const { data, truncated } = await getBreakdownInsights({
      ...input,
      maxRows: 2,
      dimension: "age",
    })
    expect(truncated).toBe(true)
    expect(data).toHaveLength(2)
  })
})

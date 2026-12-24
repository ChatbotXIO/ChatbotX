import { server } from "@chatbotx.io/vitest-config/msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  getTiktokAdGroupDiagnoses,
  isTiktokAdsEntityId,
  isTiktokAdsSystemError,
  readTiktokOperationStatuses,
  TiktokAdsException,
  TiktokAdsTransportError,
  tiktokStatusEndpointOf,
  updateTiktokEntityStatus,
} from "../src"

// A fake TikTok Business API (v1.3) answering as its docs show.

const BASE = "https://business-api.tiktok.com/open_api/v1.3"
const TOKEN = "tok-1"

const ok = (data: unknown) =>
  HttpResponse.json({ code: 0, message: "OK", request_id: "r", data })

const capturePost = (path: string, data: unknown) => {
  const seen: { body: Record<string, unknown>; token: string | null }[] = []
  server.use(
    http.post(`${BASE}/${path}/`, async ({ request }) => {
      seen.push({
        body: (await request.json()) as Record<string, unknown>,
        token: request.headers.get("Access-Token"),
      })
      return ok(data)
    }),
  )
  return seen
}

describe("status endpoints", () => {
  test.each([
    [{ level: "campaign", smartPlus: false }, "campaign/status/update"],
    [{ level: "adGroup", smartPlus: false }, "adgroup/status/update"],
    [{ level: "ad", smartPlus: false }, "ad/status/update"],
    [
      { level: "campaign", smartPlus: true },
      "smart_plus/campaign/status/update",
    ],
    [{ level: "adGroup", smartPlus: true }, "smart_plus/adgroup/status/update"],
    [{ level: "ad", smartPlus: true }, "smart_plus/ad/status/update"],
  ] as const)("%j goes to %s", (target, endpoint) => {
    expect(tiktokStatusEndpointOf(target)).toBe(endpoint)
  })

  test("a campaign switch sends the documented body and reads the changed ids", async () => {
    const seen = capturePost("campaign/status/update", {
      status: "DISABLE",
      campaign_ids: [11, "22"],
    })
    const result = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "campaign", smartPlus: false },
      ids: ["11", "22"],
      status: "DISABLE",
    })
    expect(seen).toEqual([
      {
        token: TOKEN,
        body: {
          advertiser_id: "7",
          campaign_ids: ["11", "22"],
          operation_status: "DISABLE",
        },
      },
    ])
    expect(result).toEqual({ updated: ["11", "22"], failed: [] })
  })

  test("an ordinary ad group allows partial success and maps error_list", async () => {
    const seen = capturePost("adgroup/status/update", {
      status: "ENABLE",
      adgroup_ids: ["1"],
      error_list: [{ adgroup_id: "2", error_message: "customer text" }],
    })
    const result = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "adGroup", smartPlus: false },
      ids: ["1", "2"],
      status: "ENABLE",
    })
    expect(seen[0]?.body).toMatchObject({
      adgroup_ids: ["1", "2"],
      allow_partial_success: true,
    })
    expect(result).toEqual({ updated: ["1"], failed: ["2"] })
    expect(JSON.stringify(result)).not.toContain("customer text")
  })

  test("an Upgraded Smart+ ad uses smart_plus_ad_ids and sends no partial flag", async () => {
    const seen = capturePost("smart_plus/ad/status/update", {
      smart_plus_ad_ids: ["9"],
      status: "DISABLE",
    })
    const result = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "ad", smartPlus: true },
      ids: ["9"],
      status: "DISABLE",
    })
    expect(seen[0]?.body).toEqual({
      advertiser_id: "7",
      smart_plus_ad_ids: ["9"],
      operation_status: "DISABLE",
    })
    expect(result.updated).toEqual(["9"])
  })

  test("an Upgraded Smart+ campaign reads campaign_list and error_list", async () => {
    capturePost("smart_plus/campaign/status/update", {
      campaign_list: [{ campaign_id: "5", status: "ENABLE" }],
      error_list: [{ campaign_id: "6", error_message: "x" }],
    })
    const result = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "campaign", smartPlus: true },
      ids: ["5", "6"],
      status: "ENABLE",
    })
    expect(result).toEqual({ updated: ["5"], failed: ["6"] })
  })

  test("more than 20 ids is refused before any request", async () => {
    await expect(
      updateTiktokEntityStatus(TOKEN, {
        advertiserId: "7",
        target: { level: "ad", smartPlus: false },
        ids: Array.from({ length: 21 }, (_, index) => String(index + 1)),
        status: "ENABLE",
      }),
    ).rejects.toThrow(RangeError)
  })

  test("a non-zero code throws the TikTok answer and is never retried", async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/ad/status/update/`, () => {
        calls += 1
        return HttpResponse.json({
          code: 51_065,
          message: "System error",
          request_id: "r9",
        })
      }),
    )
    const error = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "ad", smartPlus: false },
      ids: ["1"],
      status: "ENABLE",
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(TiktokAdsException)
    expect(isTiktokAdsSystemError(error)).toBe(true)
    expect(calls).toBe(1)
  })

  test("an HTTP 500 is a sanitized transport error, sent once", async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/campaign/status/update/`, () => {
        calls += 1
        return new HttpResponse(null, { status: 500 })
      }),
    )
    const error = await updateTiktokEntityStatus(TOKEN, {
      advertiserId: "7",
      target: { level: "campaign", smartPlus: false },
      ids: ["1"],
      status: "ENABLE",
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(TiktokAdsTransportError)
    expect((error as Error).message).not.toContain(TOKEN)
    expect(calls).toBe(1)
  })
})

describe("read-back", () => {
  test("campaigns are read by id with their switch", async () => {
    const seen: Record<string, string>[] = []
    server.use(
      http.get(`${BASE}/campaign/get/`, ({ request }) => {
        seen.push(
          Object.fromEntries(new URL(request.url).searchParams.entries()),
        )
        return ok({
          list: [
            {
              campaign_id: "1",
              operation_status: "ENABLE",
              secondary_status: "CAMPAIGN_STATUS_DELETE",
            },
            { campaign_id: "2", operation_status: "DISABLE" },
          ],
        })
      }),
    )
    const statuses = await readTiktokOperationStatuses(TOKEN, {
      advertiserId: "7",
      target: { level: "campaign", smartPlus: true },
      ids: ["1", "2", "3"],
    })
    // Deleted objects are returned and the secondary status is read.
    expect(JSON.parse(seen[0]?.filtering ?? "{}")).toEqual({
      campaign_ids: ["1", "2", "3"],
      primary_status: "STATUS_ALL",
    })
    expect(JSON.parse(seen[0]?.fields ?? "[]")).toContain("secondary_status")
    expect(statuses).toEqual(
      new Map([
        [
          "1",
          {
            operationStatus: "ENABLE",
            secondaryStatus: "CAMPAIGN_STATUS_DELETE",
          },
        ],
        ["2", { operationStatus: "DISABLE", secondaryStatus: null }],
      ]),
    )
  })

  test("an Upgraded Smart+ ad is read from /smart_plus/ad/get/", async () => {
    const seen: Record<string, string>[] = []
    server.use(
      http.get(`${BASE}/smart_plus/ad/get/`, ({ request }) => {
        seen.push(
          Object.fromEntries(new URL(request.url).searchParams.entries()),
        )
        return ok({
          list: [
            {
              smart_plus_ad_id: "9",
              operation_status: "DISABLE",
              secondary_status: "AD_STATUS_CAMPAIGN_DELETE",
            },
          ],
        })
      }),
    )
    const statuses = await readTiktokOperationStatuses(TOKEN, {
      advertiserId: "7",
      target: { level: "ad", smartPlus: true },
      ids: ["9"],
    })
    expect(statuses.get("9")).toEqual({
      operationStatus: "DISABLE",
      secondaryStatus: "AD_STATUS_CAMPAIGN_DELETE",
    })
    expect(JSON.parse(seen[0]?.filtering ?? "{}")).toEqual({
      smart_plus_ad_ids: ["9"],
      primary_status: "STATUS_ALL",
    })
  })
})

describe("diagnosis", () => {
  test("flattens the three suggestion categories", async () => {
    const seen: Record<string, string>[] = []
    server.use(
      http.get(`${BASE}/tool/diagnosis/get/`, ({ request }) => {
        seen.push(
          Object.fromEntries(new URL(request.url).searchParams.entries()),
        )
        return ok({
          results: [
            {
              adgroup_id: "10",
              diagnosis: {
                suggestions: [
                  {
                    creative: [{ issue_suggestion: "NOBGM", ad_id: "5" }],
                    bid_and_budget: [{ issue_suggestion: "SUGGEST_BUDGET" }],
                    event_track: [],
                  },
                ],
              },
            },
          ],
        })
      }),
    )
    const result = await getTiktokAdGroupDiagnoses(TOKEN, {
      advertiserId: "7",
      adGroupIds: ["10"],
    })
    expect(JSON.parse(seen[0]?.filtering ?? "{}")).toEqual({
      adgroup_ids: ["10"],
    })
    expect(result).toEqual([
      {
        adGroupId: "10",
        suggestions: [
          { category: "creative", issue: "NOBGM", adId: "5" },
          { category: "bid_and_budget", issue: "SUGGEST_BUDGET", adId: null },
        ],
      },
    ])
  })
})

test("only decimal strings are TikTok ids", () => {
  expect(isTiktokAdsEntityId("1700286510378002")).toBe(true)
  expect(isTiktokAdsEntityId("12a")).toBe(false)
  expect(isTiktokAdsEntityId("")).toBe(false)
})

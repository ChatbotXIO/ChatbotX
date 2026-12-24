import { beforeEach, describe, expect, test, vi } from "vitest"

// Google's answers are shaped from the v25 docs (partial failures, mutate
// responses, recommendation fields); docs only, not checked on a real account.

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return { ...actual, googleAdsHttp: { post: mocks.post, get: mocks.get } }
})

const {
  getEntityStatuses,
  getOptimizationScoreUrls,
  getRecommendations,
  isGoogleAdsEntityId,
  mutateEntityStatus,
} = await import("../src/apis/entity-management")

const credentials = { accessToken: "tok", developerToken: "dev" }
const CUSTOMER = "1234567890"

const sentPath = () => mocks.post.mock.calls[0]?.[0]
const sentBody = () => mocks.post.mock.calls[0]?.[1].json

beforeEach(() => vi.clearAllMocks())

describe("ids", () => {
  test("campaigns and ad groups are numeric, an ad is adGroupId~adId", () => {
    expect(isGoogleAdsEntityId("campaign", "123")).toBe(true)
    expect(isGoogleAdsEntityId("adGroup", "12~3")).toBe(false)
    expect(isGoogleAdsEntityId("ad", "12~3")).toBe(true)
    expect(isGoogleAdsEntityId("ad", "123")).toBe(false)
    expect(isGoogleAdsEntityId("campaign", "1 OR 1=1")).toBe(false)
  })

  test("a malformed id never reaches Google", async () => {
    await expect(
      mutateEntityStatus(credentials, CUSTOMER, {
        level: "campaign",
        ids: ["1", "x"],
        status: "PAUSED",
      }),
    ).rejects.toThrow()
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

describe("status mutate", () => {
  test.each([
    ["campaign", "campaigns", ["11"], "customers/1234567890/campaigns/11"],
    ["adGroup", "adGroups", ["21"], "customers/1234567890/adGroups/21"],
    ["ad", "adGroupAds", ["21~31"], "customers/1234567890/adGroupAds/21~31"],
  ] as const)("%s: one partial-failure mutate of the status alone", async (level, collection, ids, resourceName) => {
    mocks.post.mockResolvedValue({ results: [{ resourceName }] })

    const results = await mutateEntityStatus(credentials, CUSTOMER, {
      level,
      ids: [...ids],
      status: "PAUSED",
    })

    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(sentPath()).toBe(`customers/${CUSTOMER}/${collection}:mutate`)
    expect(sentBody()).toEqual({
      operations: [
        { update: { resourceName, status: "PAUSED" }, updateMask: "status" },
      ],
      partialFailure: true,
    })
    expect(mocks.post.mock.calls[0]?.[1].headers).toMatchObject({
      "developer-token": "dev",
    })
    expect(results).toEqual([{ id: ids[0], kind: "done" }])
  })

  test("a partial failure names the failed operation by index; the others are done", async () => {
    mocks.post.mockResolvedValue({
      results: [
        { resourceName: "customers/1234567890/campaigns/11" },
        {},
        { resourceName: "customers/1234567890/campaigns/13" },
      ],
      partialFailureError: {
        code: 3,
        message:
          "Multiple requests were attempting to modify the same resource",
        details: [
          {
            "@type":
              "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure",
            errors: [
              {
                errorCode: { databaseError: "CONCURRENT_MODIFICATION" },
                message: "Multiple requests were attempting to modify",
                location: {
                  fieldPathElements: [
                    { fieldName: "operations", index: 1 },
                    { fieldName: "update" },
                  ],
                },
              },
            ],
          },
        ],
      },
    })

    const results = await mutateEntityStatus(credentials, CUSTOMER, {
      level: "campaign",
      ids: ["11", "12", "13"],
      status: "ENABLED",
    })

    expect(results).toEqual([
      { id: "11", kind: "done" },
      {
        id: "12",
        kind: "failed",
        error: {
          category: "databaseError",
          reason: "CONCURRENT_MODIFICATION",
          message: "Multiple requests were attempting to modify",
        },
      },
      { id: "13", kind: "done" },
    ])
  })

  test("an empty result with no error is unknown, never assumed done", async () => {
    mocks.post.mockResolvedValue({ results: [{}] })

    await expect(
      mutateEntityStatus(credentials, CUSTOMER, {
        level: "campaign",
        ids: ["11"],
        status: "PAUSED",
      }),
    ).resolves.toEqual([{ id: "11", kind: "unknown" }])
  })
})

describe("status read", () => {
  test("ads: narrowed by ad group and ad ids, matched on the exact pair", async () => {
    mocks.post.mockResolvedValue([
      {
        results: [
          {
            adGroup: { id: "21" },
            adGroupAd: { status: "PAUSED", ad: { id: "31" } },
          },
          // Same ad id in another ad group: not asked for.
          {
            adGroup: { id: "22" },
            adGroupAd: { status: "ENABLED", ad: { id: "31" } },
          },
        ],
      },
    ])

    const statuses = await getEntityStatuses(credentials, CUSTOMER, {
      level: "ad",
      ids: ["21~31", "22~32"],
    })

    expect(sentBody().query).toBe(
      "SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id IN (21, 22) AND ad_group_ad.ad.id IN (31, 32)",
    )
    expect(statuses).toEqual({ "21~31": "PAUSED" })
  })

  test("campaigns: by id, one request", async () => {
    mocks.post.mockResolvedValue([
      { results: [{ campaign: { id: "11", status: "ENABLED" } }] },
    ])

    await expect(
      getEntityStatuses(credentials, CUSTOMER, {
        level: "campaign",
        ids: ["11", "12"],
      }),
    ).resolves.toEqual({ "11": "ENABLED" })
    expect(sentBody().query).toBe(
      "SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id IN (11, 12)",
    )
  })
})

describe("recommendations", () => {
  test("dismissed ones are filtered in the query; targets become our ids", async () => {
    mocks.post.mockResolvedValue([
      {
        results: [
          {
            recommendation: {
              resourceName: "customers/1234567890/recommendations/a",
              type: "CAMPAIGN_BUDGET",
              campaigns: [
                "customers/1234567890/campaigns/11",
                "customers/1234567890/campaigns/12",
              ],
            },
          },
          {
            recommendation: {
              resourceName: "customers/1234567890/recommendations/b",
              type: "KEYWORD",
              campaign: "customers/1234567890/campaigns/11",
              adGroup: "customers/1234567890/adGroups/21",
            },
          },
        ],
      },
    ])

    const { items, complete } = await getRecommendations(
      credentials,
      CUSTOMER,
      { level: "campaign" },
    )

    expect(complete).toBe(true)
    expect(sentBody().query).toBe(
      "SELECT recommendation.resource_name, recommendation.type, recommendation.campaign, recommendation.campaigns, recommendation.ad_group FROM recommendation WHERE recommendation.dismissed = FALSE LIMIT 10001",
    )
    expect(items).toEqual([
      {
        resourceName: "customers/1234567890/recommendations/a",
        type: "CAMPAIGN_BUDGET",
        campaignIds: ["11", "12"],
        adGroupId: null,
      },
      {
        resourceName: "customers/1234567890/recommendations/b",
        type: "KEYWORD",
        campaignIds: ["11"],
        adGroupId: "21",
      },
    ])
  })

  test("an ad group scope narrows the query to those ad groups", async () => {
    mocks.post.mockResolvedValue([{ results: [] }])

    await getRecommendations(credentials, CUSTOMER, {
      level: "adGroup",
      ids: ["21", "22"],
    })

    expect(sentBody().query).toBe(
      "SELECT recommendation.resource_name, recommendation.type, recommendation.campaign, recommendation.campaigns, recommendation.ad_group FROM recommendation WHERE recommendation.dismissed = FALSE AND recommendation.ad_group IN ('customers/1234567890/adGroups/21', 'customers/1234567890/adGroups/22') LIMIT 10001",
    )
  })

  test("a read that hits the row bound is incomplete, never a whole answer", async () => {
    mocks.post.mockResolvedValue([
      {
        results: Array.from({ length: 10_001 }, (_, index) => ({
          recommendation: {
            resourceName: `customers/1234567890/recommendations/${index}`,
            type: "KEYWORD",
          },
        })),
      },
    ])

    const read = await getRecommendations(credentials, CUSTOMER, {
      level: "campaign",
    })

    expect(read.complete).toBe(false)
    expect(read.items).toHaveLength(10_000)
  })

  test("the Google Ads UI link per campaign and type", async () => {
    mocks.post.mockResolvedValue([
      {
        results: [
          {
            campaign: { id: "11" },
            segments: { recommendationType: "KEYWORD" },
            metrics: { optimizationScoreUrl: "https://ads.google.com/x" },
          },
          { campaign: { id: "12" }, metrics: {} },
        ],
      },
    ])

    await expect(
      getOptimizationScoreUrls(credentials, CUSTOMER, ["11", "12"]),
    ).resolves.toEqual({
      urls: { "11:KEYWORD": "https://ads.google.com/x" },
      complete: true,
    })
    expect(sentBody().query).toBe(
      "SELECT campaign.id, segments.recommendation_type, metrics.optimization_score_url FROM campaign WHERE campaign.status != 'REMOVED' AND campaign.id IN (11, 12) LIMIT 10001",
    )
  })
})

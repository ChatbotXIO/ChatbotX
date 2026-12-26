import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return { ...actual, googleAdsHttp: { post: mocks.post, get: mocks.get } }
})

const {
  GOOGLE_ADS_CHANGE_STATUS_LIMIT,
  getChangeStatus,
  getInventoryEntities,
} = await import("../src/apis/reporting")

const credentials = { accessToken: "tok", developerToken: "dev" }
const CUSTOMER = "1234567890"
const window = { from: "2026-12-01 10:00:00", to: "2026-12-01 10:30:00" }

const sentQuery = (): string => mocks.post.mock.calls[0]?.[1].json.query
const stream = (results: unknown[]) =>
  mocks.post.mockResolvedValue([{ results }])

beforeEach(() => vi.clearAllMocks())

describe("change_status", () => {
  test("asks for the four resource types in a half-open window, oldest first, at the documented limit", async () => {
    stream([])

    await getChangeStatus(credentials, CUSTOMER, window)

    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(sentQuery()).toBe(
      "SELECT change_status.resource_type, change_status.resource_status, change_status.campaign, change_status.ad_group, change_status.ad_group_ad, change_status.campaign_budget FROM change_status WHERE change_status.last_change_date_time >= '2026-12-01 10:00:00' AND change_status.last_change_date_time < '2026-12-01 10:30:00' AND change_status.resource_type IN ('CAMPAIGN', 'AD_GROUP', 'AD_GROUP_AD', 'CAMPAIGN_BUDGET') ORDER BY change_status.last_change_date_time LIMIT 10000",
    )
    expect(GOOGLE_ADS_CHANGE_STATUS_LIMIT).toBe(10_000)
  })

  test("returns resource names only, and drops a row without a type or status", async () => {
    stream([
      {
        changeStatus: {
          resourceType: "AD_GROUP_AD",
          resourceStatus: "CHANGED",
          adGroupAd: "customers/1234567890/adGroupAds/21~31",
          adGroup: "customers/1234567890/adGroups/21",
          campaign: "customers/1234567890/campaigns/11",
        },
      },
      { changeStatus: { resourceType: "CAMPAIGN" } },
    ])

    expect(await getChangeStatus(credentials, CUSTOMER, window)).toEqual([
      {
        resourceType: "AD_GROUP_AD",
        resourceStatus: "CHANGED",
        adGroupAd: "customers/1234567890/adGroupAds/21~31",
        adGroup: "customers/1234567890/adGroups/21",
        campaign: "customers/1234567890/campaigns/11",
        campaignBudget: null,
      },
    ])
  })

  test("refuses a window that is not a local time, so nothing foreign sits in the query", async () => {
    await expect(
      getChangeStatus(credentials, CUSTOMER, {
        from: "2026-12-01' OR 1=1 --",
        to: window.to,
      }),
    ).rejects.toThrow("not valid")
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

describe("targeted inventory read", () => {
  test("by resource name: the level's own resource_name, removed entities still left out", async () => {
    stream([])

    await getInventoryEntities(credentials, CUSTOMER, "ad", {
      by: "resourceName",
      values: ["customers/1234567890/adGroupAds/21~31"],
    })

    expect(sentQuery()).toContain(
      "FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED' AND ad_group_ad.resource_name IN ('customers/1234567890/adGroupAds/21~31') LIMIT 10001",
    )
  })

  test("by campaign id and by ad group id: what sits under them", async () => {
    stream([])
    await getInventoryEntities(credentials, CUSTOMER, "adGroup", {
      by: "campaignId",
      values: ["11", "12"],
    })
    expect(sentQuery()).toContain("AND campaign.id IN (11, 12) LIMIT 10001")

    mocks.post.mockClear()
    stream([])
    await getInventoryEntities(credentials, CUSTOMER, "ad", {
      by: "adGroupId",
      values: ["21"],
    })
    expect(sentQuery()).toContain("AND ad_group.id IN (21) LIMIT 10001")
  })

  test("by campaign budget: every campaign that shares it", async () => {
    stream([])

    await getInventoryEntities(credentials, CUSTOMER, "campaign", {
      by: "campaignBudget",
      values: ["customers/1234567890/campaignBudgets/900"],
    })

    expect(sentQuery()).toContain(
      "AND campaign.campaign_budget IN ('customers/1234567890/campaignBudgets/900') LIMIT 10001",
    )
  })

  test("a value that is not an id or a resource name never reaches the query", async () => {
    await expect(
      getInventoryEntities(credentials, CUSTOMER, "campaign", {
        by: "campaignId",
        values: ["11) OR (1=1"],
      }),
    ).rejects.toThrow("not valid")
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

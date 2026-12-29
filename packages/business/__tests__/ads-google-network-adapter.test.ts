import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { resetAdsReportMocks } from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// The Google Ads reporting adapter (stage 1 PR 4). Google's answers (the
// integration's level actions), the connection and the read quota are faked;
// the snapshot store, coalescing and stale serving run for real on the shared
// in-memory Redis (helpers/ads-report-harness.ts). The exact GAQL per level is
// tested in integrations/google-ads/__tests__/reporting.test.ts.
// ---------------------------------------------------------------------------

const google = vi.hoisted(() => ({
  getSetup: vi.fn(),
  resolveDeveloperToken: vi.fn(),
  buildActionContext: vi.fn(),
  runAction: vi.fn(),
  charge: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("@chatbotx.io/utils/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils/crypto")>()),
  ...(await import("./helpers/ads-report-harness")).sha256Module,
}))
vi.mock("../src/ads-conversion", async () => ({
  ...(await import("./helpers/ads-report-harness")).conversationCountsModule,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const { mocks: fakes } = await import("./helpers/ads-report-harness")
  return {
    ...(await importOriginal<
      typeof import("@chatbotx.io/database/repositories")
    >()),
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    ...(await import("./helpers/ads-report-harness")).insightReadsModule,
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
  }
})
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  ...(await import("./helpers/ads-report-harness")).metaReaders,
}))
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-google-ads")
  >()),
  integration: { runAction: google.runAction },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: google.getSetup,
    resolveDeveloperToken: google.resolveDeveloperToken,
    buildActionContext: google.buildActionContext,
  },
}))
// TikTok's adapter shares the registry; its reads are tested in ads-tiktok-network-adapter.test.ts.
vi.mock("../src/ads-analytics/tiktok-network-adapter", () => ({
  tiktokReportingAdapter: {
    network: "tiktok",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock("../src/ads-analytics/google-read-quota", () => ({
  chargeGoogleReadQuota: google.charge,
}))

import { SLOW_SOURCE_SNAPSHOT_FRESH_MS } from "../src/ads-analytics/ad-performance-snapshot-store"
import {
  googleReportingAdapter,
  readGoogleNetworkLevel,
} from "../src/ads-analytics/google-network-adapter"
import { ADS_REPORTING_ADAPTERS } from "../src/ads-analytics/network-adapter"

const CUSTOMER = "1234567890"
const WEEK = { from: "2026-12-01", to: "2026-12-07" }
const RANGE_93_DAYS = { from: "2026-09-01", to: "2026-12-02" }

type Action = "getLevelEntities" | "getLevelMetrics" | "getLevelPurchases"

const ref = (overrides: Record<string, unknown> = {}) => ({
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
  ...overrides,
})

const budget = (overrides: Record<string, unknown> = {}) => ({
  id: "900",
  period: "DAILY",
  amountMicros: 50_000_000,
  totalAmountMicros: null,
  explicitlyShared: false,
  referenceCount: 1,
  ...overrides,
})

const campaignEntity = (overrides: Record<string, unknown> = {}) => ({
  ...ref(),
  status: "ENABLED",
  budget: budget(),
  ...overrides,
})

const metricsRow = (overrides: Record<string, unknown> = {}) => ({
  ...ref(),
  costMicros: 20_000_000,
  impressions: 1000,
  clicks: 50,
  conversions: 4,
  conversionsValue: 120,
  allConversions: 6,
  messageChats: 7,
  uniqueUsers: 800,
  ...overrides,
})

/** Google's fake answers per action and level. */
const answers = vi.hoisted(() => ({
  entities: {} as Record<string, unknown[]>,
  metrics: { currencyCode: "EUR", timeZone: "Europe/Paris", rows: [] } as {
    currencyCode: string | null
    timeZone: string | null
    rows: unknown[]
  },
  purchases: [] as unknown[],
}))

const calls = (action?: Action) =>
  google.runAction.mock.calls
    .filter(([name]) => action === undefined || name === action)
    .map(([name, input]) => ({ name, props: input.props }))

const level = (
  adsLevel: "campaign" | "adSet" | "ad",
  range: { from: string; to: string } = WEEK,
) => readGoogleNetworkLevel({ workspaceId: "1", level: adsLevel, ...range })

type Level = Extract<Awaited<ReturnType<typeof level>>, { rows: unknown }>
const served = async (
  adsLevel: "campaign" | "adSet" | "ad",
  range?: { from: string; to: string },
): Promise<Level> => {
  const result = await level(adsLevel, range)
  if ("failure" in result) {
    throw new Error(`failed: ${JSON.stringify(result.failure)}`)
  }
  return result
}

beforeEach(() => {
  resetAdsReportMocks()
  answers.entities = {
    campaign: [campaignEntity()],
    adGroup: [],
    ad: [],
  }
  answers.metrics = {
    currencyCode: "EUR",
    timeZone: "Europe/Paris",
    rows: [metricsRow()],
  }
  answers.purchases = [{ id: "11", conversions: 2, conversionsValue: 60 }]
  google.getSetup.mockReset().mockResolvedValue({
    readiness: "ready",
    integration: {
      customerId: CUSTOMER,
      descriptiveName: "Acme",
      currencyCode: "USD",
      auth: { metadata: {} },
    },
  })
  google.resolveDeveloperToken.mockReset().mockResolvedValue({
    kind: "available",
    developerToken: "dev",
    credentialId: "cred-1",
    accessLevel: "explorer",
  })
  google.buildActionContext.mockReset().mockResolvedValue({ ctx: true })
  google.charge.mockReset().mockResolvedValue({ allowed: true })
  google.runAction.mockReset().mockImplementation((name: Action, input) => {
    switch (name) {
      case "getLevelEntities":
        return Promise.resolve(answers.entities[input.props.level] ?? [])
      case "getLevelMetrics":
        return Promise.resolve(answers.metrics)
      case "getLevelPurchases":
        return Promise.resolve(answers.purchases)
      default:
        throw new Error(`unexpected action ${name}`)
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("campaign level", () => {
  test("one counted request per query: entities, numbers, purchases", async () => {
    await served("campaign")

    expect(calls()).toEqual([
      {
        name: "getLevelEntities",
        props: {
          developerToken: "dev",
          customerId: CUSTOMER,
          level: "campaign",
        },
      },
      {
        name: "getLevelMetrics",
        props: {
          developerToken: "dev",
          customerId: CUSTOMER,
          level: "campaign",
          ...WEEK,
          withReach: true,
        },
      },
      {
        name: "getLevelPurchases",
        props: {
          developerToken: "dev",
          customerId: CUSTOMER,
          level: "campaign",
          ...WEEK,
        },
      },
    ])
    expect(google.charge).toHaveBeenCalledTimes(3)
    expect(google.charge).toHaveBeenCalledWith({
      credentialId: "cred-1",
      accessLevel: "explorer",
      workspaceId: "1",
    })
  })

  test("cost micros become amounts; ratios, reach, chats, purchases and Google's own conversions", async () => {
    const result = await served("campaign")

    expect(result.adAccount).toEqual({
      id: CUSTOMER,
      name: "Acme",
      currency: "EUR",
      timezone: "Europe/Paris",
    })
    expect(result.reach).toBe("read")
    expect(result.rows).toEqual([
      expect.objectContaining({
        network: "google",
        level: "campaign",
        id: "11",
        name: "Brand",
        adAccountId: CUSTOMER,
        currency: "EUR",
        status: "active",
        configuredStatus: "ENABLED",
        hadDelivery: true,
        budget: {
          ownerLevel: "campaign",
          ownerId: "11",
          period: "daily",
          amount: 50,
          remaining: null,
          currency: "EUR",
        },
        metrics: expect.objectContaining({
          spend: 20,
          impressions: 1000,
          clicks: 50,
          ctr: 5,
          cpc: 0.4,
          cpm: 20,
          reach: 800,
          frequency: null,
          linkClicks: null,
          messagingConversationsStarted: 7,
          purchases: 2,
          purchaseValue: 60,
          purchaseRoas: 3,
          leads: null,
          comments: null,
        }),
        google: {
          conversions: 4,
          conversionsValue: 120,
          allConversions: 6,
          performanceMax: false,
          sharedBudget: null,
          adId: null,
          adType: null,
          nameFromType: false,
        },
      }),
    ])
  })

  test("over 92 days: unique users not asked, reach null and said why", async () => {
    answers.metrics.rows = [metricsRow({ uniqueUsers: null })]

    const result = await served("campaign", RANGE_93_DAYS)

    expect(calls("getLevelMetrics")[0]?.props.withReach).toBe(false)
    expect(result.reach).toBe("rangeTooLong")
    expect(result.rows[0]?.metrics.reach).toBeNull()
  })

  test("92 days exactly still reads reach", async () => {
    await served("campaign", { from: "2026-09-01", to: "2026-12-01" })

    expect(calls("getLevelMetrics")[0]?.props.withReach).toBe(true)
  })

  test("Performance Max: the campaign row has its spend and the note", async () => {
    answers.entities.campaign = [
      campaignEntity({
        id: "12",
        campaignId: "12",
        channelType: "PERFORMANCE_MAX",
      }),
    ]
    answers.metrics.rows = [
      metricsRow({
        id: "12",
        campaignId: "12",
        channelType: "PERFORMANCE_MAX",
      }),
    ]
    answers.purchases = []

    const result = await served("campaign")

    expect(result.performanceMaxCampaignIds).toEqual(["12"])
    expect(result.rows[0]).toMatchObject({
      id: "12",
      metrics: { spend: 20, purchases: 0, purchaseValue: 0 },
      google: { performanceMax: true },
    })
  })

  test("a shared budget says how many campaigns use it", async () => {
    answers.entities.campaign = [
      campaignEntity({
        budget: budget({ explicitlyShared: true, referenceCount: 3 }),
      }),
    ]

    const [row] = (await served("campaign")).rows

    expect(row?.google.sharedBudget).toEqual({ campaignCount: 3 })
  })

  test("a total (custom period) budget is a lifetime budget", async () => {
    answers.entities.campaign = [
      campaignEntity({
        budget: budget({
          period: "CUSTOM_PERIOD",
          amountMicros: null,
          totalAmountMicros: 1_500_000_000,
        }),
      }),
    ]

    const [row] = (await served("campaign")).rows

    expect(row?.budget).toMatchObject({ period: "lifetime", amount: 1500 })
  })

  test("a campaign without delivery is listed with zero spend; a removed one with delivery comes from the numbers", async () => {
    answers.entities.campaign = [
      campaignEntity({ id: "13", campaignId: "13", name: "Idle" }),
    ]
    answers.metrics.rows = [metricsRow({ id: "11" })]

    const rows = (await served("campaign")).rows

    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "13",
          hadDelivery: false,
          status: "active",
          metrics: expect.objectContaining({ spend: 0, purchases: null }),
        }),
        expect.objectContaining({
          id: "11",
          hadDelivery: true,
          status: "unknown",
          configuredStatus: null,
        }),
      ]),
    )
  })
})

describe("ad group level (our ad set)", () => {
  beforeEach(() => {
    answers.entities.adGroup = [
      {
        ...ref({
          level: "adGroup",
          id: "21",
          name: "Shoes",
          channelType: null,
          adGroupId: "21",
          adGroupName: "Shoes",
        }),
        status: "PAUSED",
        budget: null,
      },
    ]
    answers.entities.campaign = [
      campaignEntity(),
      campaignEntity({
        id: "12",
        campaignId: "12",
        channelType: "PERFORMANCE_MAX",
      }),
    ]
    answers.metrics.rows = [
      metricsRow({
        level: "adGroup",
        id: "21",
        channelType: null,
        adGroupId: "21",
        adGroupName: "Shoes",
        uniqueUsers: null,
      }),
    ]
    answers.purchases = []
  })

  test("reads ad groups and their campaigns, never reach; the campaign's budget on the row", async () => {
    const result = await served("adSet")

    expect(calls("getLevelEntities").map(({ props }) => props.level)).toEqual([
      "adGroup",
      "campaign",
    ])
    expect(calls("getLevelMetrics")[0]?.props).toMatchObject({
      level: "adGroup",
      withReach: false,
    })
    expect(result.reach).toBe("notAtLevel")
    expect(result.performanceMaxCampaignIds).toEqual(["12"])
    expect(result.rows).toEqual([
      expect.objectContaining({
        level: "adSet",
        id: "21",
        name: "Shoes",
        adSetId: "21",
        adSetName: "Shoes",
        campaignId: "11",
        status: "paused",
        budget: expect.objectContaining({
          ownerLevel: "campaign",
          ownerId: "11",
        }),
        metrics: expect.objectContaining({
          reach: null,
          messagingConversationsStarted: 7,
        }),
      }),
    ])
  })
})

describe("ad level", () => {
  test("an ad without a name shows its type and id; the row is keyed adGroupId~adId", async () => {
    answers.entities.ad = [
      {
        ...ref({
          level: "ad",
          id: "21~31",
          name: null,
          adId: "31",
          adType: "RESPONSIVE_SEARCH_AD",
          channelType: null,
          adGroupId: "21",
          adGroupName: "Shoes",
        }),
        status: "ENABLED",
        budget: null,
      },
    ]
    answers.metrics.rows = [
      metricsRow({
        level: "ad",
        id: "21~31",
        name: null,
        adId: "31",
        adType: "RESPONSIVE_SEARCH_AD",
        channelType: null,
        adGroupId: "21",
        adGroupName: "Shoes",
        messageChats: null,
        uniqueUsers: null,
      }),
    ]
    answers.purchases = [{ id: "21~31", conversions: 1, conversionsValue: 30 }]

    const result = await served("ad")

    expect(calls("getLevelEntities").map(({ props }) => props.level)).toEqual([
      "ad",
      "campaign",
    ])
    expect(result.rows).toEqual([
      expect.objectContaining({
        level: "ad",
        id: "21~31",
        name: "RESPONSIVE_SEARCH_AD 31",
        adSetId: "21",
        metrics: expect.objectContaining({
          messagingConversationsStarted: null,
          purchases: 1,
        }),
        google: expect.objectContaining({
          adId: "31",
          adType: "RESPONSIVE_SEARCH_AD",
          nameFromType: true,
        }),
      }),
    ])
  })

  test("an ad with a name keeps it", async () => {
    answers.metrics.rows = [
      metricsRow({
        level: "ad",
        id: "21~32",
        name: "Video A",
        adId: "32",
        adType: "VIDEO_AD",
        adGroupId: "21",
      }),
    ]

    const [row] = (await served("ad")).rows

    expect(row).toMatchObject({
      name: "Video A",
      google: { nameFromType: false },
    })
  })
})

describe("the daily read budget of the project (R1)", () => {
  test("spent before the first request: nothing is sent to Google", async () => {
    google.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 1800 })

    expect(await level("campaign")).toEqual({
      failure: {
        state: "unavailable",
        reason: "appThrottled",
        retryAfterSeconds: 1800,
      },
    })
    expect(google.runAction).not.toHaveBeenCalled()
  })

  test("spent in the middle of a build: the next requests are not sent", async () => {
    google.charge
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValue({ allowed: false, retryAfterSeconds: 600 })

    expect(await level("campaign")).toMatchObject({
      failure: { state: "unavailable", reason: "appThrottled" },
    })
    expect(calls().map(({ name }) => name)).toEqual(["getLevelEntities"])
  })

  test("spent after a copy: the last numbers are served stale with the reason", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await served("campaign")
    vi.advanceTimersByTime(SLOW_SOURCE_SNAPSHOT_FRESH_MS + 1000)
    google.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 1800 })

    const stale = await served("campaign")

    expect(stale.rows).toEqual(first.rows)
    expect(stale.dataAsOf).toBe(first.dataAsOf)
    expect(stale.staleFailure).toEqual({
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: 1800,
    })
  })

  test("a fresh copy costs no request", async () => {
    await served("campaign")
    google.runAction.mockClear()
    google.charge.mockClear()

    await served("campaign")

    expect(google.runAction).not.toHaveBeenCalled()
    expect(google.charge).not.toHaveBeenCalled()
  })
})

describe("states", () => {
  test("not connected", async () => {
    google.getSetup.mockResolvedValue(null)

    expect(await level("campaign")).toEqual({
      failure: { state: "notConnected" },
    })
  })

  test("a grant that needs re-authorization", async () => {
    google.getSetup.mockResolvedValue({
      readiness: "needs_reauth",
      integration: { customerId: CUSTOMER, auth: { metadata: {} } },
    })

    expect(await level("campaign")).toEqual({
      failure: { state: "reconnectRequired" },
    })
  })

  test("more than 366 days is too long, before any read", async () => {
    expect(
      await level("campaign", { from: "2025-01-01", to: "2026-12-01" }),
    ).toEqual({ failure: { state: "tooLarge", reason: "rangeTooLong" } })
    expect(google.getSetup).not.toHaveBeenCalled()
  })

  test("more rows than the bound is too large, and the rest is not read", async () => {
    answers.entities.campaign = Array.from({ length: 10_001 }, (_, index) =>
      campaignEntity({ id: String(index), campaignId: String(index) }),
    )

    expect(await level("campaign")).toEqual({
      failure: { state: "tooLarge", reason: "tooManyAds" },
    })
    expect(calls().map(({ name }) => name)).toEqual(["getLevelEntities"])
  })
})

describe("registry entry", () => {
  test("google is the Google adapter, with ad groups as its ad sets and its own conversion columns", () => {
    expect(ADS_REPORTING_ADAPTERS.google).toBe(googleReportingAdapter)
    const { columns } = googleReportingAdapter.capabilities
    expect(columns.reach?.levels).toEqual(["campaign"])
    expect(columns.messagingConversationsStarted?.levels).toEqual([
      "campaign",
      "adSet",
    ])
    expect(columns.allConversions?.levels).toEqual(["campaign", "adSet", "ad"])
    expect(columns.budgetRemaining).toBeUndefined()
  })
})

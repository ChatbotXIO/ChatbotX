import { GoogleAdsException } from "@chatbotx.io/integration-google-ads"
import { AuthException, AuthRefreshException } from "@chatbotx.io/sdk"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mocks, resetAdsReportMocks } from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// getCampaignPerformanceReport: the Google campaign table through the shared
// snapshot core. Google itself, the connection and the read quota are faked;
// the snapshot store, coalescing and stale serving run for real on the shared
// in-memory Redis (helpers/ads-report-harness.ts).
// ---------------------------------------------------------------------------

const google = vi.hoisted(() => ({
  getSetup: vi.fn(),
  resolveDeveloperToken: vi.fn(),
  readCampaignReport: vi.fn(),
  charge: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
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
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: google.getSetup,
    resolveDeveloperToken: google.resolveDeveloperToken,
    readCampaignReport: google.readCampaignReport,
  },
}))
vi.mock("../src/ads-analytics/google-read-quota", () => ({
  chargeGoogleReadQuota: google.charge,
}))

import { SLOW_SOURCE_SNAPSHOT_FRESH_MS } from "../src/ads-analytics/ad-performance-snapshot-store"
import { getCampaignPerformanceReport } from "../src/ads-analytics/campaign-performance-report"
import {
  type CampaignPerformanceReportInput,
  campaignPerformanceReportQuerySchema,
} from "../src/ads-analytics/campaign-performance-report-schema"

const HOUR = 60 * 60 * 1000
const request = (overrides: Partial<CampaignPerformanceReportInput> = {}) =>
  getCampaignPerformanceReport({
    workspaceId: "1",
    network: "google",
    from: "2026-12-01",
    to: "2026-12-07",
    ...overrides,
  })

type Ready = Extract<Awaited<ReturnType<typeof request>>, { state: "ready" }>
const ready = async (
  overrides: Partial<CampaignPerformanceReportInput> = {},
): Promise<Ready> => {
  const report = await request(overrides)
  expect(report.state).toBe("ready")
  return report as Ready
}

const campaign = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Campaign ${id}`,
  status: "ENABLED",
  costMicros: 10_000_000,
  impressions: 1000,
  clicks: 50,
  ...overrides,
})

const googleReport = (campaigns = [campaign("1")]) => ({
  currencyCode: "EUR",
  timeZone: "Europe/Paris",
  campaigns,
})

const setup = (overrides: Record<string, unknown> = {}) => ({
  readiness: "ready",
  integration: {
    customerId: "1234567890",
    descriptiveName: "Acme",
    currencyCode: "USD",
    auth: { metadata: {} },
  },
  ...overrides,
})

beforeEach(() => {
  resetAdsReportMocks()
  google.getSetup.mockReset().mockResolvedValue(setup())
  google.resolveDeveloperToken.mockReset().mockResolvedValue({
    kind: "available",
    developerToken: "dev",
    credentialId: "cred-1",
    accessLevel: "explorer",
  })
  google.readCampaignReport.mockReset().mockResolvedValue(googleReport())
  google.charge.mockReset().mockResolvedValue({ allowed: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("ready report", () => {
  test("rows carry spend in units, ratios computed from the sums, and the account's currency and timezone", async () => {
    google.readCampaignReport.mockResolvedValue(
      googleReport([
        campaign("1"),
        campaign("2", {
          name: "Brand",
          status: "PAUSED",
          costMicros: 30_000_000,
          impressions: 3000,
          clicks: 150,
        }),
        campaign("3", {
          status: "REMOVED",
          costMicros: 0,
          impressions: 0,
          clicks: 0,
        }),
      ]),
    )

    const report = await ready()

    expect(report.adAccount).toEqual({
      id: "1234567890",
      name: "Acme",
      currency: "EUR",
      timezone: "Europe/Paris",
    })
    expect(report.rows.map((row) => row.campaignId)).toEqual(["2", "1", "3"])
    expect(report.rows[0]).toEqual({
      campaignId: "2",
      campaignName: "Brand",
      network: "google",
      status: "paused",
      providerStatus: "PAUSED",
      currency: "EUR",
      spend: 30,
      impressions: 3000,
      clicks: 150,
      ctr: 5,
      cpc: 0.2,
      cpm: 10,
    })
    expect(report.rows[2]).toMatchObject({
      status: "deleted",
      ctr: null,
      cpc: null,
      cpm: null,
    })
    expect(report.totals).toEqual({
      spend: 40,
      impressions: 4000,
      clicks: 200,
      ctr: 5,
      cpc: 0.2,
      cpm: 10,
    })
    expect(report.isStale).toBe(false)
    expect(report.warnings).toEqual([])
  })

  test("an account with no campaign falls back to the stored currency and the workspace timezone", async () => {
    google.readCampaignReport.mockResolvedValue({
      currencyCode: null,
      timeZone: null,
      campaigns: [],
    })
    mocks.workspaceTimezones.mockResolvedValue([
      { timezone: "Asia/Ho_Chi_Minh" },
    ])

    const report = await ready()

    expect(report.rows).toEqual([])
    expect(report.adAccount).toMatchObject({
      currency: "USD",
      timezone: "Asia/Ho_Chi_Minh",
    })
  })

  test("search, sort and paging run on the stored copy: no second Google read", async () => {
    google.readCampaignReport.mockResolvedValue(
      googleReport([
        campaign("1", { name: "Alpha" }),
        campaign("2", { name: "Beta", costMicros: 5_000_000 }),
        campaign("3", { name: "Gamma", costMicros: 1_000_000 }),
      ]),
    )
    const first = await ready({ perPage: 2 })
    expect(first.pageCount).toBe(2)
    expect(first.totalCount).toBe(3)

    const second = await ready({
      perPage: 2,
      page: 2,
      snapshotId: first.snapshotId,
    })
    const byName = await ready({
      sortBy: "name",
      sortDirection: "asc",
      snapshotId: first.snapshotId,
    })
    const searched = await ready({
      search: "bet",
      snapshotId: first.snapshotId,
    })

    expect(second.rows.map((row) => row.campaignId)).toEqual(["3"])
    expect(byName.rows.map((row) => row.campaignName)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ])
    expect(searched.rows.map((row) => row.campaignId)).toEqual(["2"])
    expect(google.readCampaignReport).toHaveBeenCalledTimes(1)
    expect(searched.totals.spend).toBe(16)
  })

  test("the copy is fresh for 60 minutes, then the next request reads again", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    vi.advanceTimersByTime(SLOW_SOURCE_SNAPSHOT_FRESH_MS - 1000)
    await ready()
    expect(google.readCampaignReport).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2000)
    await ready()

    expect(google.readCampaignReport).toHaveBeenCalledTimes(2)
  })

  test("the read passes the range, token and charges the quota first", async () => {
    await ready()

    expect(google.charge).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: "cred-1",
        accessLevel: "explorer",
      }),
    )
    expect(google.readCampaignReport).toHaveBeenCalledWith({
      workspaceId: "1",
      integration: setup().integration,
      developerToken: "dev",
      range: { from: "2026-12-01", to: "2026-12-07" },
    })
  })

  test("more than 2,000 campaigns is tooLarge, never a cut table", async () => {
    google.readCampaignReport.mockResolvedValue(
      googleReport(Array.from({ length: 2001 }, (_, i) => campaign(`${i}`))),
    )

    expect(await request()).toEqual({ state: "tooLarge", reason: "tooManyAds" })
  })
})

describe("states", () => {
  test("no Google Ads connection is notConnected, with no read", async () => {
    google.getSetup.mockResolvedValue(null)

    expect(await request()).toEqual({ state: "notConnected" })
    expect(google.readCampaignReport).not.toHaveBeenCalled()
  })

  test("an expired grant, or a stored scope the connection lacks, is reconnectRequired", async () => {
    google.getSetup.mockResolvedValue(setup({ readiness: "needs_reauth" }))
    expect(await request()).toEqual({ state: "reconnectRequired" })

    google.getSetup.mockResolvedValue(
      setup({
        integration: {
          customerId: "1234567890",
          auth: { metadata: { scope: "openid email" } },
        },
      }),
    )
    expect(await request()).toEqual({ state: "reconnectRequired" })
    expect(google.readCampaignReport).not.toHaveBeenCalled()
  })

  test("a connection whose setup is unfinished still reads: only a lapsed grant needs a reconnect", async () => {
    google.getSetup.mockResolvedValue(setup({ readiness: "setup_incomplete" }))

    await ready()
  })

  test("a range over 366 days is tooLarge", async () => {
    expect(await request({ from: "2025-01-01", to: "2026-12-07" })).toEqual({
      state: "tooLarge",
      reason: "rangeTooLong",
    })
  })

  test.each([
    [
      "an expired token",
      new AuthException("rejected"),
      { state: "reconnectRequired" },
    ],
    [
      "a token refresh that failed for good",
      new AuthRefreshException("revoked", undefined, true),
      { state: "reconnectRequired" },
    ],
    [
      "a token refresh that ran out of transient retries",
      new AuthRefreshException("timeout", undefined, false),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "a Google user without permission on the account",
      new GoogleAdsException({
        httpStatusCode: 403,
        reason: "USER_PERMISSION_DENIED",
        details: [],
      }),
      { state: "adAccountNotFound" },
    ],
    [
      "a refused request (429)",
      new GoogleAdsException({
        httpStatusCode: 429,
        apiStatus: "RESOURCE_EXHAUSTED",
        details: [],
      }),
      { state: "unavailable", reason: "appThrottled", retryAfterSeconds: 3600 },
    ],
    [
      "a developer token the platform has not got approved",
      new GoogleAdsException({
        httpStatusCode: 403,
        reason: "DEVELOPER_TOKEN_NOT_APPROVED",
        details: [],
      }),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "a Google Cloud project that is not approved",
      new GoogleAdsException({
        httpStatusCode: 403,
        reason: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
        details: [],
      }),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "an unplanned failure",
      new Error("boom"),
      { state: "unavailable", reason: "providerUnavailable" },
    ],
  ])("%s maps to its report state, and the read was counted", async (_name, error, expected) => {
    google.readCampaignReport.mockRejectedValue(error)

    expect(await request()).toEqual(expected)
    expect(google.charge).toHaveBeenCalledTimes(1)
  })

  test("a missing Google Ads credential is unavailable, not a throw", async () => {
    google.resolveDeveloperToken.mockResolvedValue({
      kind: "credentialMissing",
    })

    expect(await request()).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
    expect(google.readCampaignReport).not.toHaveBeenCalled()
  })
})

describe("the daily read budget of the project", () => {
  test("spent with no earlier copy: unavailable with when to retry, nothing sent to Google", async () => {
    google.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 1800 })

    expect(await request()).toEqual({
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: 1800,
    })
    expect(google.readCampaignReport).not.toHaveBeenCalled()
  })

  test("spent after a copy: the last numbers are served as stale with their time and the reason, never an error", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()
    vi.advanceTimersByTime(SLOW_SOURCE_SNAPSHOT_FRESH_MS + 1000)
    google.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 1800 })

    const stale = await ready()

    expect(stale.isStale).toBe(true)
    expect(stale.dataAsOf).toBe(first.dataAsOf)
    expect(stale.rows).toEqual(first.rows)
    expect(stale.warnings).toEqual([
      { code: "appThrottled", retryAfterSeconds: 1800 },
    ])
    expect(google.readCampaignReport).toHaveBeenCalledTimes(1)
  })

  test("the copy outlives its fresh hour by another hour, so the stale numbers last", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    vi.advanceTimersByTime(1.9 * HOUR)
    google.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 })

    expect((await ready()).isStale).toBe(true)

    vi.advanceTimersByTime(0.2 * HOUR)
    expect(await request()).toMatchObject({
      state: "unavailable",
      reason: "appThrottled",
    })
  })
})

describe("input", () => {
  const parse = (patch: Record<string, unknown>) =>
    campaignPerformanceReportQuerySchema.safeParse({
      network: "google",
      from: "2026-12-01",
      to: "2026-12-07",
      ...patch,
    })

  test("the table options default, and only the network Google exists", () => {
    expect(parse({})).toMatchObject({
      success: true,
      data: { sortBy: "spend", sortDirection: "desc", page: 1, perPage: 25 },
    })
    expect(parse({ network: "meta" }).success).toBe(false)
    expect(parse({ network: undefined })).toMatchObject({
      success: true,
      data: { network: "google" },
    })
  })

  test.each([
    ["a reversed range", { from: "2026-12-08" }],
    ["a day that is not on the calendar", { to: "2026-02-31" }],
    ["a sort key of a column Google has not", { sortBy: "reach" }],
    ["a page size over 100", { perPage: 101 }],
  ])("refuses %s", (_name, patch) => {
    expect(parse(patch).success).toBe(false)
  })
})

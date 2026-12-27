import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  mocks,
  outcome,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.getBreakdown on its production path. Meta's breakdown reader and the
// connections are faked, shaped from the official docs (docs only, not checked
// on a real account); Redis (admission, Meta points, the generation) and the
// report cache run on the shared in-memory fakes. The exact Graph request is
// tested in the integration's own tests.
// ---------------------------------------------------------------------------

const fakes = vi.hoisted(() => ({ breakdown: vi.fn() }))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  getBreakdownInsights: fakes.breakdown,
}))

import { getAdsBreakdown } from "../src/ads-breakdown"
import { BREAKDOWN_CALLS_PER_MINUTE } from "../src/ads-breakdown/admission"

const WORKSPACE = "1"

const input = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE,
  network: "meta" as const,
  adAccountId: "act_1",
  from: "2026-12-01",
  to: "2026-12-07",
  dimension: "age" as const,
  ...overrides,
})

const graphRow = (overrides: Record<string, unknown> = {}) => ({
  currency: "USD",
  age: "25-34",
  gender: null,
  country: null,
  publisherPlatform: null,
  platformPosition: null,
  devicePlatform: null,
  spend: "12.50",
  impressions: 1000,
  reach: 800,
  clicks: 40,
  conversationsStarted: 3,
  leads: null,
  purchases: null,
  ...overrides,
})

beforeEach(() => {
  resetAdsReportMocks()
  mocks.sources.current = sourcesOf({
    accounts: [account("act_1")],
    unreadSources: [],
    unusableSources: [],
  })
  fakes.breakdown.mockReset().mockResolvedValue({ data: [], truncated: false })
})

describe("Meta", () => {
  test("rows in our words, reach exactly as sent per row and never added", async () => {
    fakes.breakdown.mockResolvedValue({
      data: [graphRow(), graphRow({ age: "35-44", reach: 500, spend: "7.25" })],
      truncated: false,
    })
    const result = await getAdsBreakdown(input())
    expect(result).toMatchObject({
      network: "meta",
      dimension: "age",
      currency: "USD",
      coverage: { state: "complete" },
    })
    expect(result.rows.map((row) => [row.key, row.spend, row.reach])).toEqual([
      ["25-34", "12.50", 800],
      ["35-44", "7.25", 500],
    ])
    expect(result.rows[0]).toMatchObject({
      leads: null,
      purchases: null,
      conversationsStarted: 3,
    })
    expect(result).not.toHaveProperty("totals")
  })

  test.each([
    ["gender", { gender: "female" }, "female"],
    ["country", { country: "VN" }, "VN"],
    ["device", { devicePlatform: "mobile_app" }, "mobile_app"],
    [
      "placement",
      { publisherPlatform: "instagram", platformPosition: "feed" },
      "instagram/feed",
    ],
  ])("the %s dimension names its rows", async (dimension, fields, key) => {
    fakes.breakdown.mockResolvedValue({
      data: [graphRow({ age: null, ...fields })],
      truncated: false,
    })
    const result = await getAdsBreakdown(input({ dimension }))
    expect(fakes.breakdown.mock.calls[0]?.[0]).toMatchObject({ dimension })
    expect(result.rows[0]?.key).toBe(key)
  })

  test("asks for the account's own object and range, and a bare account number is the same account", async () => {
    await getAdsBreakdown(
      input({ adAccountId: "1", level: "adSet", objectId: "555" }),
    )
    expect(fakes.breakdown.mock.calls[0]?.[0]).toMatchObject({
      adAccountId: "act_1",
      since: "2026-12-01",
      until: "2026-12-07",
      object: { level: "adSet", id: "555" },
    })
  })

  test("a repeated call is served from the cache; another range or dimension is not", async () => {
    await getAdsBreakdown(input())
    await getAdsBreakdown(input())
    expect(fakes.breakdown).toHaveBeenCalledTimes(1)
    await getAdsBreakdown(input({ dimension: "gender" }))
    await getAdsBreakdown(input({ to: "2026-12-08" }))
    await getAdsBreakdown(input({ level: "ad", objectId: "9" }))
    expect(fakes.breakdown).toHaveBeenCalledTimes(4)
  })

  test("a cut read is partial, and a failed read is never cached", async () => {
    fakes.breakdown.mockResolvedValue({ data: [graphRow()], truncated: true })
    expect((await getAdsBreakdown(input())).coverage).toEqual({
      state: "partial",
      reason: "tooManyRows",
    })
    fakes.breakdown.mockReset().mockRejectedValue(
      outcome({
        status: "exhausted",
        attempts: [{ reason: "permissionMissing" }],
      }),
    )
    const failed = await getAdsBreakdown(input({ dimension: "country" }))
    expect(failed).toMatchObject({
      rows: [],
      coverage: { state: "unavailable", reason: "permissionMissing" },
    })
    fakes.breakdown.mockResolvedValue({ data: [graphRow()], truncated: false })
    expect(
      (await getAdsBreakdown(input({ dimension: "country" }))).coverage,
    ).toEqual({ state: "complete" })
  })

  test("an account the workspace does not have is 404, but never while the account list cannot be trusted", async () => {
    await expect(
      getAdsBreakdown(input({ adAccountId: "act_77" })),
    ).rejects.toMatchObject({ code: "adAccountNotFound", httpStatusCode: 404 })
    mocks.sources.current = sourcesOf({
      accounts: [],
      accountsComplete: false,
      unreadSources: [],
      unusableSources: [],
    })
    expect(
      (await getAdsBreakdown(input({ adAccountId: "act_77" }))).coverage,
    ).toEqual({ state: "unavailable", reason: "providerUnavailable" })
    mocks.sources.current = sourcesOf({
      accounts: [],
      unreadSources: [],
      unusableSources: [{ id: "1" }],
    })
    expect(
      (await getAdsBreakdown(input({ adAccountId: "act_77" }))).coverage,
    ).toEqual({ state: "unavailable", reason: "reconnectRequired" })
    mocks.sources.current = sourcesOf({
      accounts: [],
      sources: [],
      unreadSources: [],
      unusableSources: [],
    })
    expect(
      (await getAdsBreakdown(input({ adAccountId: "act_77" }))).coverage,
    ).toEqual({ state: "unavailable", reason: "notConnected" })
    expect(fakes.breakdown).not.toHaveBeenCalled()
  })

  test("an account that is no longer the workspace's is not served from the cache", async () => {
    await getAdsBreakdown(input())
    mocks.sources.current = sourcesOf({
      accounts: [],
      unreadSources: [],
      unusableSources: [],
    })
    await expect(getAdsBreakdown(input())).rejects.toMatchObject({
      code: "adAccountNotFound",
    })
  })

  test("every physical attempt is a counted point: a full account window refuses the read", async () => {
    const window = Math.floor(Date.now() / 1000 / 300)
    mocks.kv.set(`ads:write-points:meta:act_1:${window}`, {
      value: "9000",
      expiresAt: null,
    })
    fakes.breakdown.mockImplementation(
      async (args: { attempts: { onAttempt: () => Promise<void> } }) => {
        await args.attempts.onAttempt()
        return { data: [], truncated: false }
      },
    )
    const result = await getAdsBreakdown(input())
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "throttled",
    })
    expect(result.coverage).toHaveProperty("retryAfterSeconds")
  })

  test("an unexpected error is `providerUnavailable`, not a failed call", async () => {
    fakes.breakdown.mockRejectedValue(new Error("boom"))
    expect((await getAdsBreakdown(input())).coverage).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })
})

describe("other networks", () => {
  test.each([
    "google",
    "tiktok",
  ] as const)("%s answers not supported without any call", async (network) => {
    const result = await getAdsBreakdown(input({ network }))
    expect(result.rows).toEqual([])
    expect(result.coverage).toEqual({
      state: "unavailable",
      reason: "networkNotSupported",
    })
    expect(fakes.breakdown).not.toHaveBeenCalled()
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })
})

describe("admission", () => {
  test("a workspace's calls past the minute's limit are refused before anything is read", async () => {
    for (let call = 0; call < BREAKDOWN_CALLS_PER_MINUTE; call++) {
      await getAdsBreakdown(input())
    }
    fakes.breakdown.mockClear()
    mocks.resolveSources.mockClear()
    const result = await getAdsBreakdown(input())
    expect(fakes.breakdown).not.toHaveBeenCalled()
    expect(mocks.resolveSources).not.toHaveBeenCalled()
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "throttled",
    })
  })

  test("Redis failing refuses the read (fail closed)", async () => {
    mocks.failing.add("incrWithWindow")
    const result = await getAdsBreakdown(input())
    expect(fakes.breakdown).not.toHaveBeenCalled()
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "throttled",
    })
  })
})

describe("input", () => {
  test.each([
    ["a level without an object", { level: "campaign" }],
    ["an object without a level", { objectId: "5" }],
    ["an object id that is not digits", { level: "ad", objectId: "1] OR [" }],
    ["a backwards range", { from: "2026-12-08", to: "2026-12-07" }],
    ["a range over 366 days", { from: "2025-01-01", to: "2026-12-07" }],
    ["a day that is not on the calendar", { from: "2026-02-30" }],
    ["a dimension we do not have", { dimension: "interest" }],
  ])("%s is refused", async (_label, overrides) => {
    await expect(getAdsBreakdown(input(overrides))).rejects.toThrow()
    expect(fakes.breakdown).not.toHaveBeenCalled()
  })
})

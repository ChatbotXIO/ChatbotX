import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admit: vi.fn(),
  pages: [] as unknown[],
  pageCalls: [] as { page: number; grain: string }[],
  aliases: [] as { adKey: string; aliasKeys: string[] }[],
  readError: null as unknown,
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/admission", () => ({
  admitBulkRead: (request: unknown) => state.admit(request),
}))
vi.mock("../src/ads-analytics/tiktok-reporting-access", () => ({
  MAX_PAGES: 3,
  failureOfTiktokRead: () =>
    Promise.resolve({ state: "unavailable", reason: "providerUnavailable" }),
}))
vi.mock("../src/ads-settings/service", () => ({ adsSettingsService: {} }))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: () =>
      Promise.resolve({
        kind: "connected",
        row: { id: "conn-1", auth: {}, advertisers: [] },
        accessToken: "token",
        appId: "app",
        secret: "secret",
      }),
  },
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  advertisingInventoryRepository: {
    listAccounts: () =>
      Promise.resolve([
        { id: "acc-1", network: "tiktok", accountKey: "adv-1" },
        { id: "acc-2", network: "meta", accountKey: "adv-1" },
      ]),
    listAdAliases: () => Promise.resolve(state.aliases),
  },
}))
vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readInsightPage: (
    _token: string,
    request: { page: number; grain: string },
  ) => {
    state.pageCalls.push({ page: request.page, grain: request.grain })
    if (state.readError) {
      return Promise.reject(state.readError)
    }
    return Promise.resolve(state.pages[request.page - 1])
  },
}))

const { tiktokInsightsAdapter } = await import(
  "../src/ads-sync/insights/tiktok"
)
const { RunSupersededError } = await import("../src/ads-sync/types")

const metrics = (overrides: Record<string, string | null> = {}) => ({
  spend: null,
  impressions: null,
  reach: null,
  clicks: null,
  purchases: null,
  purchaseValue: null,
  comments: null,
  directMessageConversations: null,
  messagingAppConversations: null,
  ...overrides,
})

const page = (
  rows: unknown[],
  extra: { totalPage?: number; truncated?: boolean } = {},
) => ({ rows, totalPage: 1, truncated: false, ...extra })

const input = {
  workspaceId: "ws-1",
  credentialId: "cred-1",
  accountKey: "adv-1",
  currency: "USD",
  accountTimezone: "Asia/Ho_Chi_Minh",
  access: [],
  grain: "daily" as const,
  level: "ad" as const,
  window: { from: "2026-12-01", to: "2026-12-02" },
  jobClass: "insights" as const,
  heartbeat: vi.fn(() => Promise.resolve()),
}

beforeEach(() => {
  state.admit.mockReset().mockResolvedValue({ admitted: true })
  state.pages = []
  state.pageCalls = []
  state.aliases = []
  state.readError = null
  input.heartbeat.mockClear()
})

describe("tiktokInsightsAdapter.readInsights", () => {
  test("maps rows to insight metrics and keeps spend an exact decimal", async () => {
    state.pages = [
      page([
        {
          adId: "ad-1",
          localDate: "2026-12-01",
          localHour: null,
          metrics: metrics({
            spend: "0.30",
            impressions: "100",
            reach: "80",
            clicks: "7",
            purchaseValue: "12.5",
            directMessageConversations: "2",
          }),
        },
      ]),
    ]
    const read = await tiktokInsightsAdapter.readInsights(input)
    expect(read).toMatchObject({ outcome: "complete" })
    expect(read.outcome === "complete" && read.rows).toEqual([
      {
        entityKey: "ad-1",
        localDate: "2026-12-01",
        localHour: null,
        metrics: expect.objectContaining({
          spend: "0.30",
          impressions: 100,
          reach: 80,
          clicksAll: 7,
          purchaseValue: "12.5",
          tiktokDirectMessageConversations: "2",
          comments: null,
          linkClicks: null,
        }),
      },
    ])
  })

  test("pages to the last page, each page admitted with the report endpoint", async () => {
    const row = (adId: string) => ({
      adId,
      localDate: "2026-12-01",
      localHour: null,
      metrics: metrics({ spend: "1" }),
    })
    state.pages = [
      page([row("a")], { totalPage: 2 }),
      page([row("b")], { totalPage: 2 }),
    ]
    const read = await tiktokInsightsAdapter.readInsights(input)
    expect(read.outcome === "complete" && read.rows).toHaveLength(2)
    expect(state.admit).toHaveBeenCalledTimes(2)
    expect(state.admit).toHaveBeenCalledWith(
      expect.objectContaining({
        jobClass: "insights",
        target: expect.objectContaining({
          network: "tiktok",
          advertiserId: "adv-1",
          endpoint: "report/integrated/get",
        }),
      }),
    )
  })

  test("folds creative ids into the canonical ad, summing and dropping reach", async () => {
    state.aliases = [{ adKey: "smart-1", aliasKeys: ["cre-1", "cre-2"] }]
    const row = (adId: string, spend: string, reach: string) => ({
      adId,
      localDate: "2026-12-01",
      localHour: null,
      metrics: metrics({ spend, impressions: "10", reach }),
    })
    state.pages = [
      page([
        row("cre-1", "0.10", "5"),
        row("cre-2", "0.25", "6"),
        row("other", "1", "7"),
      ]),
    ]
    const read = await tiktokInsightsAdapter.readInsights(input)
    const rows = read.outcome === "complete" ? read.rows : []
    expect(rows).toHaveLength(2)
    expect(
      rows.find((entry) => entry.entityKey === "smart-1")?.metrics,
    ).toMatchObject({
      spend: "0.35",
      impressions: 20,
      reach: null,
    })
    expect(
      rows.find((entry) => entry.entityKey === "other")?.metrics.reach,
    ).toBe(7)
  })

  test("a refused admission is later, never a failure of the account", async () => {
    state.admit.mockResolvedValue({
      admitted: false,
      reason: "budget",
      retryAfterSeconds: 3600,
    })
    const read = await tiktokInsightsAdapter.readInsights(input)
    expect(read).toMatchObject({
      outcome: "failed",
      failure: { category: "throttled", retryAfterSeconds: 3600 },
    })
    expect(state.pageCalls).toHaveLength(0)
  })

  test("a cut report (20,000-ad throttle) is tooLarge, not partial rows", async () => {
    state.pages = [page([], { truncated: true })]
    expect(await tiktokInsightsAdapter.readInsights(input)).toEqual({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
  })

  test("more pages than the page limit is tooLarge", async () => {
    state.pages = [1, 2, 3, 4].map(() => page([], { totalPage: 10 }))
    expect(await tiktokInsightsAdapter.readInsights(input)).toEqual({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
  })

  test("a run taken over while reading is superseded", async () => {
    input.heartbeat.mockRejectedValueOnce(new RunSupersededError())
    expect(await tiktokInsightsAdapter.readInsights(input)).toEqual({
      outcome: "superseded",
    })
    expect(state.admit).not.toHaveBeenCalled()
  })

  test("an hourly window of more than one day is refused before any request", async () => {
    const read = await tiktokInsightsAdapter.readInsights({
      ...input,
      grain: "hourly",
    })
    expect(read).toMatchObject({
      outcome: "failed",
      failure: { category: "invalidRequest" },
    })
    expect(state.admit).not.toHaveBeenCalled()
  })

  test("reads an hourly day with its hours", async () => {
    state.pages = [
      page([
        {
          adId: "ad-1",
          localDate: "2026-12-01",
          localHour: 13,
          metrics: metrics({ spend: "2" }),
        },
      ]),
    ]
    const read = await tiktokInsightsAdapter.readInsights({
      ...input,
      grain: "hourly",
      window: { from: "2026-12-01", to: "2026-12-01" },
    })
    expect(read.outcome === "complete" && read.rows[0]).toMatchObject({
      localHour: 13,
    })
    expect(state.pageCalls[0]?.grain).toBe("hourly")
  })
})

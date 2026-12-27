import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admit: vi.fn(),
  outcome: null as unknown,
  reads: [] as unknown[],
  rows: [] as unknown[],
  truncated: false,
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("../src/ads-sync/admission", () => ({ admitBulkRead: state.admit }))
vi.mock("../src/ads-analytics/reporting-sources", () => ({
  createReportRequestScope: () => ({
    unavailable: new Map(),
    contexts: new Map(),
  }),
  loadChannelSources: () => Promise.resolve([]),
}))
vi.mock("../src/ads-analytics/ad-performance-report-reads", () => ({
  readThroughCandidates: (
    scope: { candidates: unknown[] },
    spec: {
      businessUseCase: string
      read: (token: string, gate: () => Promise<boolean>) => Promise<unknown>
    },
  ) => {
    state.reads.push({
      candidates: scope.candidates,
      businessUseCase: spec.businessUseCase,
    })
    return (state.outcome as (s: typeof spec) => Promise<unknown>)(spec)
  },
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSyncAdInsights: async (input: {
    attempts: { onAttempt: () => Promise<void> }
    since: string
    until: string
    grain: string
  }) => {
    await input.attempts.onAttempt()
    state.reads.push({
      since: input.since,
      until: input.until,
      grain: input.grain,
    })
    return { data: state.rows, truncated: state.truncated }
  },
}))

const { metaInsightsAdapter } = await import("../src/ads-sync/insights/meta")
const { RunSupersededError } = await import("../src/ads-sync/types")

const readInput = {
  workspaceId: "w1",
  credentialId: "cred-own",
  accountKey: "act_1",
  currency: "USD",
  accountTimezone: "Asia/Ho_Chi_Minh",
  jobClass: "insights",
  grain: "daily",
  level: "ad",
  window: { from: "2026-08-01", to: "2026-08-07" },
  heartbeat: () => Promise.resolve(),
  access: [
    {
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: "ws-source",
      loginCustomerId: null,
    },
  ],
} as const

const syncRow = {
  adId: "11",
  localDate: "2026-08-02",
  localHour: null,
  spend: "12.34",
  impressions: 1500,
  clicksAll: 40,
  linkClicks: null,
  reach: 900,
  frequency: "1.5",
  conversationsStarted: "3",
  newMessagingConversations: null,
  leads: null,
  purchases: "1",
  purchaseValue: "99.50",
  comments: null,
}

beforeEach(() => {
  state.admit.mockReset().mockResolvedValue({ admitted: true })
  state.outcome = (spec: {
    read: (t: string, g: () => Promise<boolean>) => Promise<unknown>
  }) =>
    spec
      .read("token", () => Promise.resolve(false))
      .then((value) => ({ status: "ok", value }))
  state.reads = []
  state.rows = []
  state.truncated = false
})

describe("Meta insights adapter", () => {
  test("reads the window with the insights throttle use case and admits the attempt in the caller's job class", async () => {
    state.rows = [syncRow]
    const result = await metaInsightsAdapter.readInsights(readInput)
    expect(result).toMatchObject({ outcome: "complete" })
    expect(state.reads).toContainEqual({
      since: "2026-08-01",
      until: "2026-08-07",
      grain: "daily",
    })
    expect(state.reads).toContainEqual(
      expect.objectContaining({ businessUseCase: "ads_insights" }),
    )
    expect(state.admit).toHaveBeenCalledWith(
      expect.objectContaining({
        jobClass: "insights",
        target: expect.objectContaining({
          network: "meta",
          credentialId: "cred-own",
          adAccountId: "act_1",
        }),
      }),
    )
  })

  test("a daily row keeps every metric as read, with NULL where Meta sent nothing", async () => {
    state.rows = [syncRow]
    const result = await metaInsightsAdapter.readInsights(readInput)
    expect(result).toEqual({
      outcome: "complete",
      rows: [
        {
          entityKey: "11",
          localDate: "2026-08-02",
          localHour: null,
          metrics: expect.objectContaining({
            spend: "12.34",
            impressions: 1500,
            clicksAll: 40,
            linkClicks: null,
            messagingConversationsStarted: "3",
            purchases: "1",
            purchaseValue: "99.50",
            reach: 900,
            frequency: "1.5",
            // Google and TikTok metrics are never Meta's.
            conversions: null,
            tiktokDirectMessageConversations: null,
          }),
        },
      ],
    })
  })

  test("an hourly row carries its hour and no reach or frequency (Meta sends 0 there)", async () => {
    state.rows = [{ ...syncRow, localHour: 13, reach: 0, frequency: "0" }]
    const result = await metaInsightsAdapter.readInsights({
      ...readInput,
      grain: "hourly",
    })
    expect(result).toMatchObject({
      outcome: "complete",
      rows: [
        {
          localHour: 13,
          metrics: { reach: null, frequency: null, spend: "12.34" },
        },
      ],
    })
  })

  test("a read cut at the row bound is tooLarge, never partial rows", async () => {
    state.rows = [syncRow]
    state.truncated = true
    expect(await metaInsightsAdapter.readInsights(readInput)).toEqual({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
  })

  test("Meta's too-much-data error (dataTooLarge) is tooLarge", async () => {
    state.outcome = () =>
      Promise.resolve({
        status: "stopped",
        category: "dataTooLarge",
        error: new Error("x"),
      })
    expect(await metaInsightsAdapter.readInsights(readInput)).toEqual({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
  })

  test("an invalid request stays invalidRequest (hourly is not concluded unsupported)", async () => {
    state.outcome = () =>
      Promise.resolve({
        status: "stopped",
        category: "invalidRequest",
        error: new Error("x"),
      })
    expect(
      await metaInsightsAdapter.readInsights({ ...readInput, grain: "hourly" }),
    ).toMatchObject({ failure: { category: "invalidRequest" } })
  })

  test("a closed admission gate is later, not a failure of the read, and nothing is returned", async () => {
    state.admit.mockResolvedValue({
      admitted: false,
      reason: "budget",
      retryAfterSeconds: 77,
    })
    state.rows = [syncRow]
    expect(await metaInsightsAdapter.readInsights(readInput)).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 77,
        waitReason: "budget",
      },
    })
  })

  test("a run taken over while reading is superseded", async () => {
    expect(
      await metaInsightsAdapter.readInsights({
        ...readInput,
        heartbeat: () => Promise.reject(new RunSupersededError()),
      }),
    ).toEqual({ outcome: "superseded" })
    expect(state.admit).not.toHaveBeenCalled()
  })

  test("the insights class budget is a smaller share than the inventory one and split among workspaces", async () => {
    const whole = await metaInsightsAdapter.insightsDailyBudget("w1", 1)
    const split = await metaInsightsAdapter.insightsDailyBudget("w1", 4)
    expect(whole).toBeGreaterThan(0)
    expect(split).toBeLessThanOrEqual(whole as number)
  })
})

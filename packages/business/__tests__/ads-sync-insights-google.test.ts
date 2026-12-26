import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admit: { admitted: true } as
    | { admitted: true }
    | { admitted: false; reason: string; retryAfterSeconds: number },
  customerId: "123-456-7890",
  runAction: vi.fn(),
  admitBulkRead: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/admission", () => ({
  admitBulkRead: (input: unknown) => {
    state.admitBulkRead(input)
    return Promise.resolve(state.admit)
  },
}))
vi.mock("../src/ads-analytics/google-reporting-access", () => ({
  googleReportingIntegrationOf: () =>
    Promise.resolve({
      integration: {
        id: "int-1",
        customerId: state.customerId,
        loginCustomerId: null,
      },
    }),
  googleReadTokenOf: () =>
    Promise.resolve({
      token: {
        credentialId: "cred",
        accessLevel: "basic",
        developerToken: "dev",
      },
    }),
  googleActionContextOf: () => Promise.resolve({}),
}))
vi.mock("../src/ads-analytics/google-read-failure", () => ({
  failureOfGoogleRead: () => undefined,
}))
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  integration: { runAction: state.runAction },
}))

const { googleInsightsAdapter } = await import(
  "../src/ads-sync/insights/google"
)
const { RunSupersededError } = await import("../src/ads-sync/types")

const baseInput = {
  workspaceId: "ws-1",
  credentialId: "cred-1",
  accountKey: "1234567890",
  currency: "USD",
  accountTimezone: "America/New_York",
  access: [],
  level: "ad" as const,
  window: { from: "2026-12-01", to: "2026-12-07" },
  jobClass: "insights" as const,
  heartbeat: () => Promise.resolve(),
}

const dailyInput = { ...baseInput, grain: "daily" as const }

const insightRow = (over: Record<string, unknown> = {}) => ({
  entityKey: "g1~a1",
  date: "2026-12-01",
  hour: null,
  costMicros: 1_234_500,
  impressions: 100,
  clicks: 7,
  conversions: 1.5,
  conversionsValue: 12.25,
  allConversions: 2,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  state.admit = { admitted: true }
  state.customerId = "123-456-7890"
})

describe("Google insights adapter", () => {
  test("maps a row to exact decimals and leaves the metrics Google does not send NULL", async () => {
    state.runAction.mockResolvedValue([insightRow()])

    const read = await googleInsightsAdapter.readInsights(dailyInput)

    expect(read).toEqual({
      outcome: "complete",
      rows: [
        {
          entityKey: "g1~a1",
          localDate: "2026-12-01",
          localHour: null,
          metrics: expect.objectContaining({
            spend: "1.234500",
            impressions: 100,
            clicksAll: 7,
            conversions: "1.500000",
            conversionsValue: "12.250000",
            allConversions: "2.000000",
            linkClicks: null,
            purchases: null,
            purchaseValue: null,
            reach: null,
            leads: null,
          }),
        },
      ],
    })
  })

  test("an explicit zero from Google stays 0, not NULL", async () => {
    state.runAction.mockResolvedValue([
      insightRow({ costMicros: 0, impressions: 0, clicks: 0 }),
    ])

    const read = await googleInsightsAdapter.readInsights(dailyInput)

    expect(read).toMatchObject({
      rows: [{ metrics: { spend: "0.000000", impressions: 0, clicksAll: 0 } }],
    })
  })

  test("asks for the grain and window of the input, one request, admitted in the caller's class", async () => {
    state.runAction.mockResolvedValue([])

    await googleInsightsAdapter.readInsights({
      ...baseInput,
      grain: "hourly",
      level: "adSet",
      jobClass: "correction",
    })

    expect(state.runAction).toHaveBeenCalledTimes(1)
    expect(state.runAction.mock.calls[0]?.[1].props).toMatchObject({
      customerId: "123-456-7890",
      grain: "hourly",
      from: "2026-12-01",
      to: "2026-12-07",
    })
    expect(state.admitBulkRead).toHaveBeenCalledWith(
      expect.objectContaining({ jobClass: "correction" }),
    )
  })

  test("hourly rows carry their local hour", async () => {
    state.runAction.mockResolvedValue([
      insightRow({ entityKey: "g1", hour: 0 }),
    ])

    const read = await googleInsightsAdapter.readInsights({
      ...baseInput,
      grain: "hourly",
      level: "adSet",
    })

    expect(read).toMatchObject({ rows: [{ entityKey: "g1", localHour: 0 }] })
  })

  test("a closed gate is later (throttled), not a failure, and nothing is requested", async () => {
    state.admit = { admitted: false, reason: "budget", retryAfterSeconds: 90 }

    const read = await googleInsightsAdapter.readInsights(dailyInput)

    expect(read).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 90,
        waitReason: "budget",
      },
    })
    expect(state.runAction).not.toHaveBeenCalled()
  })

  test("more rows than the bound is tooLarge, never a partial read", async () => {
    state.runAction.mockResolvedValue(
      Array.from({ length: 10_001 }, (_, index) =>
        insightRow({ entityKey: `g~${index}` }),
      ),
    )

    const read = await googleInsightsAdapter.readInsights(dailyInput)

    expect(read).toEqual({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
  })

  test("a run taken over while reading is superseded", async () => {
    const read = await googleInsightsAdapter.readInsights({
      ...dailyInput,
      heartbeat: () => Promise.reject(new RunSupersededError()),
    })

    expect(read).toEqual({ outcome: "superseded" })
    expect(state.runAction).not.toHaveBeenCalled()
  })

  test("another customer's job reads nothing", async () => {
    const read = await googleInsightsAdapter.readInsights({
      ...dailyInput,
      accountKey: "999",
    })

    expect(read).toEqual({
      outcome: "failed",
      failure: { category: "permission" },
    })
    expect(state.runAction).not.toHaveBeenCalled()
  })

  test("a workspace's daily budget is the insights share of the credential's cap", async () => {
    const insights = await googleInsightsAdapter.insightsDailyBudget("ws-1", 1)
    const budgets = await googleInsightsAdapter.insightsDailyBudget("ws-1", 4)

    expect(insights).toBeGreaterThan(0)
    expect(budgets).toBeLessThanOrEqual(insights ?? 0)
  })
})

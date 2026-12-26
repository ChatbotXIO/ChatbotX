import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  dailyRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// getDailyPerformanceReport: the Overview chart is built from the ad report's
// snapshot of the same input (currency, timezone, accounts, ad ids), so it only
// reads the included accounts' daily insights and the per-day conversation counts.
// The fakes (an in-memory Redis, Meta readers, conversation counts, reporting
// sources) are shared: see helpers/ads-report-harness.ts.
// ---------------------------------------------------------------------------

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

import { getAdPerformanceReport } from "../src/ads-analytics/ad-performance-report"
import { getDailyPerformanceReport } from "../src/ads-analytics/daily-performance-report"
import type { DailyPerformanceReportInput } from "../src/ads-analytics/reporting-schema"

const MINUTE = 60_000

const request = (overrides: Partial<DailyPerformanceReportInput> = {}) =>
  getDailyPerformanceReport({
    workspaceId: "1",
    adAccountId: "act_1",
    from: "2026-06-01",
    to: "2026-06-03",
    ...overrides,
  })

const aggregate = (overrides: Partial<DailyPerformanceReportInput> = {}) =>
  request({ adAccountId: undefined, ...overrides })

type Ready = Extract<Awaited<ReturnType<typeof request>>, { state: "ready" }>
const ready = async (
  overrides: Partial<DailyPerformanceReportInput> = {},
): Promise<Ready> => {
  const report = await request(overrides)
  expect(report.state).toBe("ready")
  return report as Ready
}

/** How many report builds the workspace's shared budget has counted. */
const buildsCharged = () =>
  Number(mocks.kv.get("ads:report:build-rate:1")?.value ?? 0)

const gateAccount = (id: string) =>
  mocks.kv.set(`ads:throttle:meta:ads_insights:act:act_${id}`, {
    value: "true",
    expiresAt: null,
  })

beforeEach(() => {
  resetAdsReportMocks()
  mocks.details.mockResolvedValue({
    id: "act_1",
    name: "Acme",
    currency: "USD",
    timezoneName: "Asia/Ho_Chi_Minh",
  })
  mocks.inventory.mockResolvedValue({ data: [{ id: "1" }], truncated: false })
  mocks.adInsights.mockResolvedValue({
    data: [{ ad_id: "2" }],
    truncated: false,
  })
  mocks.dailyFunnel.mockResolvedValue([
    { date: "2026-06-01", adId: "1", conversations: 2 },
    { date: "2026-06-01", adId: null, conversations: 1 },
    { date: "2026-06-02", adId: "2", conversations: 4 },
  ])
})

afterEach(() => {
  vi.useRealTimers()
})

describe("points", () => {
  test("one point per day: spend from the daily insights, conversations from the daily counts", async () => {
    expect(await request()).toMatchObject({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "USD",
      isStale: false,
      warnings: [],
      points: [
        { date: "2026-06-01", spend: 10, conversations: 3 },
        { date: "2026-06-02", spend: 0, conversations: 4 },
        { date: "2026-06-03", spend: 5.5, conversations: 0 },
      ],
    })
  })

  test("splits the counts: the report's ads (inventory and delivery) and the ad-less ones are conversations, any other ad is apart and never added", async () => {
    mocks.dailyFunnel.mockResolvedValue([
      { date: "2026-06-01", adId: "1", conversations: 2 },
      { date: "2026-06-01", adId: null, conversations: 1 },
      { date: "2026-06-01", adId: "99", conversations: 7 },
      { date: "2026-06-02", adId: "2", conversations: 4 },
    ])
    mocks.dailyEvents.mockResolvedValue([
      { date: "2026-06-01", adId: "1", leads: 2, purchases: 1 },
      { date: "2026-06-01", adId: null, leads: 1, purchases: 0 },
      { date: "2026-06-01", adId: "99", leads: 5, purchases: 5 },
    ])

    const report = await ready()

    expect(report.points[0]).toMatchObject({
      conversations: 3,
      otherConversations: 7,
      leads: 3,
      purchases: 1,
    })
    expect(report.points[1]).toMatchObject({
      conversations: 4,
      otherConversations: 0,
      leads: 0,
    })
    expect(mocks.dailyFunnel).toHaveBeenCalledTimes(1)
    expect(mocks.dailyFunnel.mock.calls[0][0]).not.toHaveProperty("adIds")
  })

  test("the workspace's only ad account: leads and purchases count every ad, also one with no row in the report", async () => {
    mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
    mocks.dailyEvents.mockResolvedValue([
      { date: "2026-06-01", adId: "1", leads: 2, purchases: 1 },
      { date: "2026-06-01", adId: "99", leads: 5, purchases: 5 },
    ])

    expect((await ready()).points[0]).toMatchObject({ leads: 7, purchases: 6 })
  })

  test("asks Meta for one row per day and the counts for all channels in the account's timezone", async () => {
    await request()

    expect(mocks.dailyInsights).toHaveBeenCalledWith(
      expect.objectContaining({
        timeIncrement: 1,
        since: "2026-06-01",
        until: "2026-06-03",
      }),
    )
    const range = {
      workspaceId: "1",
      since: new Date("2026-05-31T17:00:00.000Z"),
      until: new Date("2026-06-03T16:59:59.999Z"),
      timezone: "Asia/Ho_Chi_Minh",
      allChannels: true,
    }
    expect(mocks.dailyFunnel).toHaveBeenCalledWith(range)
    expect(mocks.dailyEvents).toHaveBeenCalledWith(range)
  })

  test("a conversation channel narrows the counts instead of all channels", async () => {
    await request({ conversationChannel: "messenger" })

    const call = mocks.dailyFunnel.mock.calls[0]?.[0]
    expect(call).toMatchObject({ channel: "messenger" })
    expect(call).not.toHaveProperty("allChannels")
  })

  test("buckets the range in the account's timezone across a DST change", async () => {
    mocks.details.mockResolvedValue({
      id: "act_1",
      currency: "USD",
      timezoneName: "America/New_York",
    })

    await request({ from: "2026-03-07", to: "2026-03-09" })

    // 2026-03-08 is the 23-hour spring-forward day: EST start, EDT end.
    expect(mocks.dailyFunnel).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date("2026-03-07T05:00:00.000Z"),
        until: new Date("2026-03-10T03:59:59.999Z"),
        timezone: "America/New_York",
      }),
    )
  })

  test("a range two years back is a normal chart", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") })

    const report = await request({ from: "2024-12-01", to: "2024-12-03" })

    expect(report.state).toBe("ready")
  })
})

describe("one set of Meta reads with the ad report", () => {
  test("a cold ad report and chart requested together read the inventory and the ad insights once", async () => {
    const [report, chart] = await Promise.all([
      getAdPerformanceReport({
        workspaceId: "1",
        adAccountId: "act_1",
        from: "2026-06-01",
        to: "2026-06-03",
      }),
      request(),
    ])

    expect(report.state).toBe("ready")
    expect(chart.state).toBe("ready")
    expect(mocks.inventory).toHaveBeenCalledTimes(1)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
    expect(mocks.accountInsights).toHaveBeenCalledTimes(1)
    expect(mocks.dailyInsights).toHaveBeenCalledTimes(1)
  })

  test("a chart after the ad report reuses its snapshot", async () => {
    await getAdPerformanceReport({
      workspaceId: "1",
      adAccountId: "act_1",
      from: "2026-06-01",
      to: "2026-06-03",
    })

    await ready()

    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
    expect(mocks.dailyInsights).toHaveBeenCalledTimes(1)
  })

  test("a report that cannot be built is the chart's outcome", async () => {
    mocks.adInsights.mockRejectedValue(
      outcome({
        status: "exhausted",
        attempts: [{ reason: "tokenInvalid" }],
      }),
    )

    expect(await request()).toEqual({ state: "reconnectRequired" })
    expect(mocks.dailyInsights).not.toHaveBeenCalled()
  })
})

describe("inboxIds", () => {
  test("narrows the counts to the inboxes' integrations once; spend stays the account's", async () => {
    mocks.funnel.mockResolvedValue([{ adId: "1", conversations: 1 }])

    const report = await request({ inboxIds: ["12", "11"] })

    expect(mocks.dailyFunnel).toHaveBeenCalledTimes(1)
    expect(mocks.dailyFunnel.mock.calls[0]?.[0]).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901", "902"],
    })
    expect(report).toMatchObject({
      inboxes: [
        { id: "12", channel: "whatsapp", integrationId: "902" },
        { id: "11", channel: "whatsapp", integrationId: "901" },
      ],
      points: [{ spend: 10 }, { spend: 0 }, { spend: 5.5 }],
    })
  })

  test("leads and purchases of the account's ads count even when the ad has no conversation from the inboxes in the range", async () => {
    mocks.funnel.mockResolvedValue([{ adId: "1", conversations: 1 }])
    mocks.dailyEvents.mockResolvedValue([
      { date: "2026-06-01", adId: "2", leads: 2, purchases: 1 },
      { date: "2026-06-01", adId: "99", leads: 5, purchases: 5 },
    ])

    const report = await ready({ inboxIds: ["11"] })

    expect(report.points[0]).toMatchObject({ leads: 2, purchases: 1 })
  })

  test("the inboxes are part of the key, in any order", async () => {
    await request({ inboxIds: ["11", "12"] })
    await request({ inboxIds: ["12", "11"] })
    await request({ inboxIds: ["11"] })

    expect(mocks.dailyFunnel).toHaveBeenCalledTimes(2)
  })

  test("a selection that is not the workspace's is a 400", async () => {
    await expect(request({ inboxIds: ["11", "99"] })).rejects.toMatchObject({
      key: "invalidInboxIds",
    })
    expect(mocks.dailyInsights).not.toHaveBeenCalled()
  })
})

describe("build budget", () => {
  test("a cold chart charges only the report it is built from; a cached chart none", async () => {
    await request()
    expect(buildsCharged()).toBe(1)

    await request()
    expect(buildsCharged()).toBe(1)
  })

  test("a spent budget is unavailable/rateLimited and Meta is not called", async () => {
    mocks.kv.set("ads:report:build-rate:1", {
      value: "10",
      expiresAt: Date.now() + MINUTE,
    })

    expect(await request()).toEqual({
      state: "unavailable",
      reason: "rateLimited",
      retryAfterSeconds: 60,
    })
    expect(mocks.inventory).not.toHaveBeenCalled()
  })
})

describe("states", () => {
  test("notConnected when the workspace has no reporting source", async () => {
    mocks.sources.current = sourcesOf({ sources: [] })

    expect(await request()).toEqual({ state: "notConnected" })
    expect(mocks.details).not.toHaveBeenCalled()
  })

  test("adAccountNotFound when every source lacks permission", async () => {
    mocks.inventory.mockRejectedValue(
      outcome({
        status: "exhausted",
        attempts: [{ reason: "permissionMissing" }],
      }),
    )

    expect(await request()).toEqual({ state: "adAccountNotFound" })
  })

  test("tooLarge when the daily insights are cut at the row bound", async () => {
    mocks.dailyInsights.mockResolvedValue({ data: [], truncated: true })

    expect(await request()).toEqual({
      state: "tooLarge",
      reason: "tooManyAds",
    })
  })

  test("unavailable with the retry hint when Meta throttles the daily read", async () => {
    mocks.dailyInsights.mockRejectedValue(
      outcome({
        status: "stopped",
        category: "accountThrottled",
        retryAfterSeconds: 90,
        error: new Error("throttled"),
      }),
    )

    expect(await request()).toEqual({
      state: "unavailable",
      reason: "accountThrottled",
      retryAfterSeconds: 90,
    })
  })

  test("a failed build is not cached: the next call reads again", async () => {
    mocks.dailyInsights.mockRejectedValueOnce(
      outcome({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("meta down"),
      }),
    )

    expect((await request()).state).toBe("unavailable")
    expect((await request()).state).toBe("ready")
  })

  test("warns when a source needs a reconnect", async () => {
    mocks.sources.current = sourcesOf({
      sources: [
        { kind: "workspace", label: null, health: "connected" },
        {
          kind: "channel",
          channel: "messenger",
          integrationId: "9",
          label: "Page",
          health: "reconnectRequired",
        },
      ],
    })

    expect((await ready()).warnings).toEqual([
      { code: "someSourcesNeedReconnect" },
    ])
  })

  test("any other failure is unavailable, never thrown", async () => {
    mocks.resolveSources.mockRejectedValue(new Error("database down"))

    expect(await request()).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })
})

describe("a stale chart", () => {
  test("a throttle on the refresh serves the old points with one warning", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    gateAccount("1")

    const stale = await ready()

    expect(stale).toMatchObject({
      isStale: true,
      points: first.points,
      warnings: [{ code: "accountThrottled" }],
    })
  })

  test("a spent build budget is a rateLimited warning on the old points", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.kv.set("ads:report:build-rate:1", {
      value: "10",
      expiresAt: Date.now() + MINUTE,
    })

    expect(await ready()).toMatchObject({
      isStale: true,
      warnings: [{ code: "rateLimited", retryAfterSeconds: 60 }],
    })
  })

  test("a provider failure is a providerUnavailable warning on the old points", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.resolveSources.mockRejectedValue(new Error("database down"))

    expect(await request()).toMatchObject({ state: "unavailable" })

    mocks.resolveSources.mockImplementation(() =>
      Promise.resolve(mocks.sources.current),
    )
    mocks.dailyInsights.mockRejectedValue(
      outcome({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("meta down"),
      }),
    )
    expect(await ready()).toMatchObject({
      isStale: true,
      warnings: [{ code: "providerUnavailable" }],
    })
  })

  test("a permanent failure is the answer, never old points", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.inventory.mockRejectedValue(
      outcome({ status: "exhausted", attempts: [{ reason: "tokenInvalid" }] }),
    )
    mocks.swr.clear()

    expect(await request()).toEqual({ state: "reconnectRequired" })
  })

  test("an ad report served stale makes the chart stale too, with the report's reason, even when the daily read would work", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.swr.clear()
    mocks.inventory.mockRejectedValue(
      outcome({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("meta down"),
      }),
    )
    mocks.dailyInsights.mockClear()

    expect(await ready()).toMatchObject({
      isStale: true,
      points: first.points,
      warnings: [{ code: "providerUnavailable" }],
    })
    expect(mocks.dailyInsights).not.toHaveBeenCalled()
  })

  test("without an older chart, a chart built from a stale ad report is fresh for 60 seconds only", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await getAdPerformanceReport({
      workspaceId: "1",
      adAccountId: "act_1",
      from: "2026-06-01",
      to: "2026-06-03",
    })
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.swr.clear()
    mocks.inventory.mockRejectedValue(
      outcome({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("meta down"),
      }),
    )

    await ready()
    mocks.dailyInsights.mockClear()
    await vi.advanceTimersByTimeAsync(30_000)
    await ready()
    expect(mocks.dailyInsights).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(31_000)

    expect(await ready()).toMatchObject({
      isStale: true,
      warnings: [{ code: "providerUnavailable" }],
    })
  })

  test("a refresh that works clears the stale flag", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)

    expect(await ready()).toMatchObject({ isStale: false, warnings: [] })
  })
})

describe("cache", () => {
  test("a second identical call is served from the cache", async () => {
    await request()
    const reads = mocks.dailyInsights.mock.calls.length

    await request()

    expect(mocks.dailyInsights).toHaveBeenCalledTimes(reads)
  })

  test("a new sources fingerprint, range or channel is a new entry", async () => {
    await request()
    mocks.sources.current = sourcesOf({ sourcesFingerprint: "fp2" })
    await request()
    await request({ to: "2026-06-04" })
    await request({ conversationChannel: "messenger" })

    expect(mocks.dailyInsights).toHaveBeenCalledTimes(4)
  })
})

describe("over several ad accounts", () => {
  type Call = { adAccountId: string }
  const useAccounts = (...accounts: ReturnType<typeof account>[]) => {
    mocks.sources.current = sourcesOf({ accounts })
  }
  const providerDown = () =>
    outcome({
      status: "stopped",
      category: "providerUnavailable",
      error: new Error("meta down"),
    })

  beforeEach(() => {
    useAccounts(account("act_1"), account("act_2"), account("act_3"))
    mocks.inventory.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: [{ id: `${adAccountId}-ad` }],
        truncated: false,
      }),
    )
    mocks.adInsights.mockResolvedValue({ data: [], truncated: false })
    mocks.dailyInsights.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: [
          dailyRow("2026-06-01", 10),
          dailyRow("2026-06-03", adAccountId === "act_1" ? 1 : 2),
        ],
        truncated: false,
      }),
    )
  })

  test("sums each day's spend over the accounts and counts conversations once, split into the accounts' ads and the rest", async () => {
    mocks.dailyFunnel.mockResolvedValue([
      { date: "2026-06-01", adId: "act_1-ad", conversations: 2 },
      { date: "2026-06-01", adId: null, conversations: 1 },
      { date: "2026-06-02", adId: "act_2-ad", conversations: 4 },
    ])

    const report = await aggregate()

    expect(report).toMatchObject({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "USD",
      availableCurrencies: ["USD"],
      warnings: [],
      points: [
        { date: "2026-06-01", spend: 30, conversations: 3 },
        { date: "2026-06-02", spend: 0, conversations: 4 },
        { date: "2026-06-03", spend: 5, conversations: 0 },
      ],
      adAccounts: [
        { id: "act_1", included: true },
        { id: "act_2", included: true },
        { id: "act_3", included: true },
      ],
    })
    expect(mocks.dailyFunnel).toHaveBeenCalledTimes(1)
  })

  test("the zone is the accounts' shared one, else the workspace's, for the counts and the day cut", async () => {
    await aggregate()
    expect(mocks.dailyFunnel.mock.calls[0][0]).toMatchObject({
      timezone: "Asia/Ho_Chi_Minh",
      since: new Date("2026-05-31T17:00:00.000Z"),
    })

    useAccounts(
      account("act_1", "USD", "Asia/Tokyo"),
      account("act_2", "USD", "Europe/Paris"),
    )
    const mixed = await aggregate()

    expect(mixed).toMatchObject({ timezone: "America/New_York" })
    expect(mocks.dailyFunnel.mock.calls[1][0]).toMatchObject({
      timezone: "America/New_York",
      since: new Date("2026-06-01T04:00:00.000Z"),
    })
  })

  test("a group of one account is the single-account chart: the same cache entry", async () => {
    useAccounts(
      account("act_1", "USD"),
      account("act_2", "EUR"),
      account("act_3", "EUR"),
    )
    await request({ adAccountId: "act_1" })
    const calls = mocks.dailyInsights.mock.calls.length

    const report = await aggregate({ currency: "USD" })

    expect(report).toMatchObject({ state: "ready", currency: "USD" })
    expect(report).not.toHaveProperty("adAccounts")
    expect(mocks.dailyInsights).toHaveBeenCalledTimes(calls)
  })

  test("an account whose daily read fails is left out and listed; the chart sums the others", async () => {
    mocks.dailyInsights.mockImplementation(({ adAccountId }: Call) => {
      if (adAccountId === "act_2") {
        throw outcome({
          status: "exhausted",
          attempts: [{ reason: "permissionMissing" }],
        })
      }
      return Promise.resolve({
        data: [dailyRow("2026-06-01", 10)],
        truncated: false,
      })
    })

    mocks.dailyFunnel.mockResolvedValue([
      { date: "2026-06-01", adId: "act_1-ad", conversations: 1 },
      { date: "2026-06-01", adId: "act_2-ad", conversations: 2 },
      { date: "2026-06-01", adId: "act_3-ad", conversations: 3 },
    ])
    mocks.dailyEvents.mockResolvedValue([
      { date: "2026-06-01", adId: "act_1-ad", leads: 1, purchases: 0 },
      { date: "2026-06-01", adId: "act_2-ad", leads: 2, purchases: 0 },
      { date: "2026-06-01", adId: "act_3-ad", leads: 3, purchases: 0 },
    ])

    const report = await aggregate()

    expect(report).toMatchObject({
      points: [{ spend: 20 }, { spend: 0 }, { spend: 0 }],
      adAccounts: [
        { id: "act_1", included: true },
        { id: "act_2", included: false, reason: "adAccountNotFound" },
        { id: "act_3", included: true },
      ],
      warnings: [{ code: "providerUnavailable" }],
    })
    // act_2's ads are not in the chart's spend: their conversations are other ones; leads are of every ad, as no account was picked.
    expect((report as Ready).points[0]).toMatchObject({
      conversations: 4,
      otherConversations: 2,
      leads: 6,
    })
  })

  test("an account the report left out is not read for its daily spend", async () => {
    gateAccount("2")

    const report = await aggregate()

    expect(report).toMatchObject({
      adAccounts: [
        { id: "act_1", included: true },
        { id: "act_2", included: false, reason: "accountThrottled" },
        { id: "act_3", included: true },
      ],
      warnings: [{ code: "providerUnavailable" }],
    })
    expect(
      mocks.dailyInsights.mock.calls.map(([call]) => call.adAccountId).sort(),
    ).toEqual(["act_1", "act_3"])
  })

  test("a partial chart is fresh for 60 seconds only: the missing account comes back after that", async () => {
    vi.useFakeTimers({ now: Date.now() })
    gateAccount("2")
    await aggregate()
    const charged = buildsCharged()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(await aggregate()).toMatchObject({ isStale: false })
    expect(buildsCharged()).toBe(charged)

    mocks.kv.delete("ads:throttle:meta:ads_insights:act:act_2")
    await vi.advanceTimersByTimeAsync(31_000)
    const recovered = await aggregate()

    expect(recovered).toMatchObject({ isStale: false, warnings: [] })
    expect((recovered as Ready).adAccounts?.every((a) => a.included)).toBe(true)
  })

  test("an older partial chart is rebuilt, never served as the stale answer", async () => {
    vi.useFakeTimers({ now: Date.now() })
    gateAccount("2")
    await aggregate()
    await vi.advanceTimersByTimeAsync(61_000)

    expect(await aggregate()).toMatchObject({
      isStale: false,
      adAccounts: [
        { included: true },
        { id: "act_2", included: false },
        { included: true },
      ],
    })
  })

  test("an incomplete account list keeps the aggregate, warns, says so and is fresh for 60 seconds", async () => {
    vi.useFakeTimers({ now: Date.now() })
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1")],
      accountsComplete: false,
    })

    expect(await aggregate()).toMatchObject({
      accountsComplete: false,
      adAccounts: [{ id: "act_1", included: true }],
      warnings: [{ code: "providerUnavailable" }],
    })
    const reads = mocks.dailyInsights.mock.calls.length

    await vi.advanceTimersByTimeAsync(61_000)
    await aggregate()
    expect(mocks.dailyInsights.mock.calls.length).toBeGreaterThan(reads)
  })

  test("a temporary failure of an account with an older chart serves it as stale with a warning", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await aggregate()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.dailyInsights.mockImplementation(({ adAccountId }: Call) => {
      if (adAccountId === "act_2") {
        throw providerDown()
      }
      return Promise.resolve({ data: [], truncated: false })
    })

    expect(await aggregate()).toMatchObject({
      isStale: true,
      points: (first as Ready).points,
      warnings: [{ code: "providerUnavailable" }],
    })
  })

  test("a throttled account in the report with an older complete chart serves the chart as stale", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await aggregate()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    gateAccount("2")

    expect(await aggregate()).toMatchObject({
      isStale: true,
      points: (first as Ready).points,
    })
  })

  test("with inboxes the counts are narrowed once for the union; spend stays the accounts'", async () => {
    mocks.funnel.mockResolvedValue([
      { adId: "act_1-ad", conversations: 1 },
      { adId: "act_2-ad", conversations: 1 },
    ])

    const report = await aggregate({ inboxIds: ["11"] })

    expect(mocks.dailyFunnel).toHaveBeenCalledTimes(1)
    expect(mocks.dailyFunnel.mock.calls[0][0]).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901"],
    })
    expect(report).toMatchObject({
      points: [{ spend: 30 }, { spend: 0 }, { spend: 5 }],
    })
  })
})

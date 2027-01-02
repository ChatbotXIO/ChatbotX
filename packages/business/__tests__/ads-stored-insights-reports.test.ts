import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  adRow,
  insightRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  snapshotKeys,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// The cutover of the Meta reports to our stored daily numbers: the ad report
// and the daily chart read stored days only where the stored copy covers every
// day of the range, keep reach live, say where each number came from, and never
// serve a snapshot built in another read mode. The fakes are the Ads report
// harness's; the stored rows are what `advertisingInsightReadRepository`
// returns.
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
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
    ...(await import("./helpers/ads-report-harness")).insightReadsModule,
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
import type { AdPerformanceReportInput } from "../src/ads-analytics/ad-performance-report-schema"
import { getDailyPerformanceReport } from "../src/ads-analytics/daily-performance-report"

const TIMEZONE = "Asia/Ho_Chi_Minh"

/** The range every test asks for; its days are 2026-05-31T17:00Z to 2026-06-07T17:00Z in Ho Chi Minh time. */
const RANGE = { from: "2026-06-01", to: "2026-06-07" }

const request = (overrides: Partial<AdPerformanceReportInput> = {}) =>
  getAdPerformanceReport({
    workspaceId: "1",
    adAccountId: "act_1",
    ...RANGE,
    ...overrides,
  })

type Ready = Extract<Awaited<ReturnType<typeof request>>, { state: "ready" }>
const ready = async (
  overrides: Partial<AdPerformanceReportInput> = {},
): Promise<Ready> => {
  const report = await request(overrides)
  expect(report.state).toBe("ready")
  return report as Ready
}

/** What `findDailyAdReadStates` returns for an account whose stored days cover `RANGE` (and a month before). */
const storedState = (
  overrides: {
    id?: string
    isActive?: boolean
    coveredFromAt?: string
    coveredToAt?: string
    dataAsOf?: string
    lastCorrectionAt?: string | null
    cadenceMinutes?: number | null
  } = {},
) => ({
  account: {
    id: overrides.id ?? "10",
    timezone: TIMEZONE,
    currency: "USD",
    isActive: overrides.isActive ?? true,
  },
  coverage: {
    coveredFromAt: new Date(overrides.coveredFromAt ?? "2026-04-30T17:00:00Z"),
    coveredToAt: new Date(overrides.coveredToAt ?? "2026-06-08T17:00:00Z"),
    accountTimezone: TIMEZONE,
    dataAsOf: new Date(overrides.dataAsOf ?? "2026-06-08T10:00:00Z"),
    lastCorrectionAt: new Date(
      overrides.lastCorrectionAt ?? "2026-06-08T09:00:00Z",
    ),
  },
  cadenceMinutes: overrides.cadenceMinutes ?? 30,
})

/** One ad's range sums as the repository returns them (decimal text, NULL = no day had the number). */
const storedSum = (
  adId: string,
  overrides: Record<string, string | null> = {},
) => ({
  entityKey: adId,
  spend: "12.5",
  impressions: "1000",
  clicksAll: "50",
  linkClicks: "30",
  messagingConversationsStarted: "4",
  newMessagingConversations: "3",
  leads: null,
  purchases: "2",
  purchaseValue: "80",
  comments: null,
  ...overrides,
})

const useStored = (accountKey = "act_1", state = storedState()) => {
  mocks.storedStates.mockResolvedValue(new Map([[accountKey, state]]))
}

beforeEach(() => {
  resetAdsReportMocks()
  Reflect.deleteProperty(process.env, "ADS_INSIGHTS_READ_ENABLED")
  mocks.details.mockResolvedValue({
    id: "act_1",
    name: "Acme",
    currency: "USD",
    timezoneName: TIMEZONE,
  })
  mocks.storedSums.mockResolvedValue([storedSum("1")])
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(process.env, "ADS_INSIGHTS_READ_ENABLED")
})

describe("a range the stored days cover", () => {
  test("the delivery numbers are the stored sums, reach and frequency are read for the whole range, and the answer says so", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-08T10:10:00Z"))
    useStored()
    mocks.adInsights.mockResolvedValue({
      data: [insightRow("1", { reach: 80, frequency: 1.5, spend: 999 })],
      truncated: false,
    })
    mocks.accountInsights.mockResolvedValue({
      data: [insightRow("x", { reach: 900, frequency: 2, spend: 999 })],
      truncated: false,
    })

    const report = await ready()

    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({
      adId: "1",
      spend: 12.5,
      impressions: 1000,
      clicks: 50,
      linkClicks: 30,
      messagingConversationsStarted: 4,
      newMessagingConversations: 3,
      leads: null,
      purchases: 2,
      purchaseValue: 80,
      comments: null,
      reach: 80,
      frequency: 1.5,
      hadDelivery: true,
    })
    // Ratios are computed from the sums, in Meta's units.
    expect(report.rows[0]?.ctr).toBeCloseTo(5)
    expect(report.rows[0]?.cpc).toBeCloseTo(0.25)
    expect(report.rows[0]?.cpm).toBeCloseTo(12.5)
    expect(report.rows[0]?.purchaseRoas).toBeCloseTo(6.4)
    expect(report.totals).toMatchObject({ spend: 12.5, reach: 900 })
    expect(report.insights).toEqual({
      coverage: "complete",
      delivery: {
        source: "stored",
        dataAsOf: Date.parse("2026-06-08T09:00:00Z"),
      },
      isDelayed: false,
      reach: { source: "live" },
    })
    expect(mocks.storedSums).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        advertisingAccountId: "10",
        fromAt: new Date("2026-05-31T17:00:00Z"),
        toAt: new Date("2026-06-07T17:00:00Z"),
        fromDate: "2026-06-01",
        toDate: "2026-06-07",
      }),
    )
  })

  test("a failed reach read keeps the stored numbers and says reach is unavailable, and the report is fresh for a minute only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-08T10:30:00Z"))
    useStored()
    mocks.adInsights.mockRejectedValue(
      outcome({ status: "stopped", category: "providerUnavailable" }),
    )
    mocks.accountInsights.mockRejectedValue(
      outcome({ status: "stopped", category: "providerUnavailable" }),
    )

    const report = await ready()

    expect(report.rows[0]).toMatchObject({
      spend: 12.5,
      reach: null,
      frequency: null,
    })
    expect(report.totals).toMatchObject({ spend: 12.5, reach: null })
    expect(report.insights).toMatchObject({
      coverage: "complete",
      reach: { source: "unavailable" },
    })
    expect(report.isStale).toBe(false)

    vi.setSystemTime(new Date("2026-06-08T10:32:00Z"))
    mocks.adInsights.mockClear()
    await request()
    // Past its minute the report is built again: the reach is tried again.
    expect(mocks.adInsights).toHaveBeenCalled()
  })

  test("a permission lost at the network is the report's answer, not a missing reach", async () => {
    useStored()
    mocks.adInsights.mockRejectedValue(
      outcome({ status: "exhausted", attempts: [{ reason: "tokenInvalid" }] }),
    )

    expect(await request()).toEqual({ state: "reconnectRequired" })
  })

  test("the reach of one range is read once for every page and report of it", async () => {
    useStored()

    await ready()
    await ready({ perPage: 10, page: 1, sortBy: "name", sortDirection: "asc" })
    mocks.kv.clear()
    await ready()

    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
    expect(mocks.accountInsights).toHaveBeenCalledTimes(1)
  })

  test("an ad the inventory no longer lists keeps its campaign and ad set (they are looked up with the ad)", async () => {
    useStored()
    mocks.inventory.mockResolvedValue({ data: [], truncated: false })
    mocks.storedSums.mockResolvedValue([storedSum("9")])
    mocks.adInsights.mockResolvedValue({ data: [], truncated: false })
    mocks.lookup.mockResolvedValue([
      {
        id: "9",
        name: "Gone",
        status: "PAUSED",
        effective_status: "ARCHIVED",
        campaign: { id: "c9", name: "Campaign 9" },
        adset: { id: "s9", name: "Set 9" },
      },
    ])

    const report = await ready()

    expect(mocks.lookup).toHaveBeenCalledWith(
      expect.objectContaining({ adIds: ["9"], withParents: true }),
    )
    expect(report.rows[0]).toMatchObject({
      adId: "9",
      adName: "Gone",
      campaignId: "c9",
      campaignName: "Campaign 9",
      adSetId: "s9",
      adSetName: "Set 9",
      spend: 12.5,
    })
  })

  test("an ad the lookup leaves out (deleted) keeps its id and numbers; names and parents are null, status unknown", async () => {
    useStored()
    mocks.inventory.mockResolvedValue({ data: [], truncated: false })
    mocks.storedSums.mockResolvedValue([storedSum("8"), storedSum("9")])
    mocks.adInsights.mockResolvedValue({ data: [], truncated: false })
    mocks.lookup.mockResolvedValue([
      {
        id: "8",
        name: "Archived",
        effective_status: "ARCHIVED",
        campaign: { id: "c8", name: "Campaign 8" },
        adset: { id: "s8", name: "Set 8" },
      },
    ])

    const report = await ready({ perPage: 100 })

    expect(mocks.lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        adIds: expect.arrayContaining(["8", "9"]),
        withParents: true,
        withPageIdentity: true,
      }),
    )
    const omitted = report.rows.find((row) => row.adId === "9")
    expect(omitted).toMatchObject({
      adName: null,
      campaignId: null,
      campaignName: null,
      adSetId: null,
      adSetName: null,
      status: "unknown",
      spend: 12.5,
    })
    expect(report.rows.find((row) => row.adId === "8")).toMatchObject({
      adName: "Archived",
      campaignId: "c8",
    })
  })

  test("a number the network did not send is unknown in every ratio built from it, not 0", async () => {
    useStored()
    mocks.storedSums.mockResolvedValue([
      storedSum("1", {
        spend: null,
        clicksAll: null,
        impressions: "1000",
        linkClicks: "10",
        purchaseValue: "80",
      }),
    ])

    const [row] = (await ready()).rows

    expect(row).toMatchObject({
      spend: 0,
      clicks: 0,
      ctr: null,
      cpc: null,
      cpm: null,
      linkCtr: 1,
      linkCpc: null,
      purchaseRoas: null,
    })
  })

  test("an ad that began delivering after the last sync keeps its reach, and so does an account with no stored day yet", async () => {
    useStored()
    mocks.storedSums.mockResolvedValue([])
    mocks.inventory.mockResolvedValue({ data: [adRow("1")], truncated: false })
    mocks.adInsights.mockResolvedValue({
      data: [insightRow("1", { reach: 100, frequency: 2 })],
      truncated: false,
    })
    mocks.accountInsights.mockResolvedValue({
      data: [insightRow("x", { reach: 100, frequency: 2 })],
      truncated: false,
    })

    const report = await ready()

    expect(report.rows[0]).toMatchObject({
      adId: "1",
      reach: 100,
      frequency: 2,
    })
    expect(report.totals).toMatchObject({ reach: 100, frequency: 2 })
    expect(report.insights.reach.source).toBe("live")
  })

  test("a reach cache that fails (a lock timeout, the store) costs the reach, not the report", async () => {
    useStored()
    mocks.adInsights.mockRejectedValue(new Error("lock timeout"))

    const report = await ready()

    expect(report.rows[0]).toMatchObject({ spend: 12.5, reach: null })
    expect(report.insights.reach.source).toBe("unavailable")
  })

  test("narrowed to inboxes the totals are the rows' and the account totals are not read", async () => {
    useStored()
    mocks.funnel.mockResolvedValue([{ adId: "1", conversations: 3 }])

    const report = await ready({ inboxIds: ["11"] })

    expect(mocks.accountInsights).not.toHaveBeenCalled()
    expect(report.totals).toMatchObject({ spend: 12.5, conversations: 3 })
    expect(report.insights.coverage).toBe("complete")
  })
})

describe("a range the stored days do not cover", () => {
  test("reads the network as before and says nothing was stored", async () => {
    useStored("act_1", storedState({ coveredFromAt: "2026-06-03T17:00:00Z" }))

    const report = await ready()

    expect(mocks.storedSums).not.toHaveBeenCalled()
    expect(report.rows[0]).toMatchObject({ spend: 10 })
    expect(report.insights).toEqual({
      coverage: "none",
      delivery: { source: "live", dataAsOf: null },
      isDelayed: false,
      reach: { source: "live" },
    })
  })

  test.each([
    ["an inactive account", storedState({ isActive: false })],
    [
      "a coverage cut in another time zone",
      {
        ...storedState(),
        coverage: {
          ...storedState().coverage,
          accountTimezone: "America/New_York",
        },
      },
    ],
    ["an account with no stored days", { ...storedState(), coverage: null }],
  ])("%s reads the network", async (_name, state) => {
    useStored("act_1", state)

    const report = await ready()

    expect(mocks.storedSums).not.toHaveBeenCalled()
    expect(report.insights.coverage).toBe("none")
  })

  test("a store that cannot be read reads the network instead of failing the report", async () => {
    mocks.storedStates.mockRejectedValue(new Error("db down"))

    const report = await ready()

    expect(report.insights.coverage).toBe("none")
    expect(report.rows[0]).toMatchObject({ spend: 10 })
  })

  test("coverage cut off by the retention floor is not claimed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    // 25 months before 2028-07-01 is 2026-06-01: the range starts a day before the floor.
    vi.setSystemTime(new Date("2028-07-01T00:00:00Z"))
    useStored()

    const report = await ready()

    expect(mocks.storedSums).not.toHaveBeenCalled()
    expect(report.insights.coverage).toBe("none")
  })
})

describe("the emergency switch and the snapshot of another mode", () => {
  test("switched off, every report reads the network and a snapshot built from stored days is not served", async () => {
    useStored()
    const stored = await ready()
    expect(stored.rows[0]).toMatchObject({ spend: 12.5 })
    expect(snapshotKeys()).toHaveLength(1)

    process.env.ADS_INSIGHTS_READ_ENABLED = "false"
    const live = await ready()

    expect(live.rows[0]).toMatchObject({ spend: 10 })
    expect(live.insights.coverage).toBe("none")
    expect(snapshotKeys()).toHaveLength(2)
  })

  test("a plan that could not be made reads live and keeps its snapshot apart from every other mode", async () => {
    mocks.storedStates.mockRejectedValueOnce(new Error("db down"))
    const unplanned = await ready()
    expect(unplanned.rows[0]).toMatchObject({ spend: 10 })

    // The store answers again, and then the switch goes off: neither finds the snapshot of the failed plan.
    useStored()
    expect((await ready()).rows[0]).toMatchObject({ spend: 12.5 })
    process.env.ADS_INSIGHTS_READ_ENABLED = "false"
    expect((await ready()).rows[0]).toMatchObject({ spend: 10 })
    expect(snapshotKeys()).toHaveLength(3)
  })

  test("coverage gained after a live snapshot is not hidden by it", async () => {
    const live = await ready()
    expect(live.rows[0]).toMatchObject({ spend: 10 })

    useStored()
    const stored = await ready()

    expect(stored.rows[0]).toMatchObject({ spend: 12.5 })
    expect(stored.insights.coverage).toBe("complete")
  })
})

describe("how late the stored numbers are", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-08T12:00:00Z"))
  })

  test("a recent day last read longer ago than two scheduled passes is delayed", async () => {
    useStored(
      "act_1",
      storedState({ dataAsOf: "2026-06-08T09:00:00Z", cadenceMinutes: 30 }),
    )

    const report = await ready()

    expect(report.insights.isDelayed).toBe(true)
    expect(report.insights.delivery.dataAsOf).toBe(
      Date.parse("2026-06-08T09:00:00Z"),
    )
  })

  test("a read within two scheduled passes is not delayed", async () => {
    useStored(
      "act_1",
      storedState({ dataAsOf: "2026-06-08T11:30:00Z", cadenceMinutes: 30 }),
    )

    expect((await ready()).insights.isDelayed).toBe(false)
  })

  test("the older days the network still corrects are as fresh as the last completed correction, not as the newest chunk", async () => {
    // The newest chunk is a minute old, but the days of the range before the last three were last corrected two days ago.
    useStored(
      "act_1",
      storedState({
        dataAsOf: "2026-06-08T11:59:00Z",
        lastCorrectionAt: "2026-06-05T11:00:00Z",
      }),
    )

    const report = await ready({ from: "2026-05-25", to: "2026-06-08" })

    expect(report.insights.isDelayed).toBe(true)
    expect(report.insights.delivery.dataAsOf).toBe(
      Date.parse("2026-06-05T11:00:00Z"),
    )
  })

  test("days no correction can change any more are never delayed", async () => {
    useStored(
      "act_1",
      storedState({
        coveredFromAt: "2026-03-01T00:00:00Z",
        dataAsOf: "2026-06-01T00:00:00Z",
        lastCorrectionAt: "2026-06-01T00:00:00Z",
      }),
    )

    const report = await ready({ from: "2026-04-01", to: "2026-04-30" })

    expect(report.insights.coverage).toBe("complete")
    expect(report.insights.isDelayed).toBe(false)
    // No pass reads those days any more: there is no read time to claim.
    expect(report.insights.delivery.dataAsOf).toBeNull()
  })

  test("a correction that never completed is unknown, so late", async () => {
    useStored("act_1", {
      ...storedState(),
      coverage: { ...storedState().coverage, lastCorrectionAt: null },
    })

    const report = await ready({ from: "2026-05-25", to: "2026-06-08" })

    // Late, and no time to show: the recent days' time must not stand for the older ones.
    expect(report.insights.isDelayed).toBe(true)
    expect(report.insights.delivery.dataAsOf).toBeNull()
  })

  test("days that left the correction window while the sync was stopped were never made final: late, with the time of the last correction", async () => {
    vi.setSystemTime(new Date("2026-07-03T12:00:00Z"))
    useStored(
      "act_1",
      storedState({
        dataAsOf: "2026-06-02T09:00:00Z",
        lastCorrectionAt: "2026-06-02T09:00:00Z",
      }),
    )

    const report = await ready({ from: "2026-06-01", to: "2026-06-01" })

    expect(report.insights.isDelayed).toBe(true)
    expect(report.insights.delivery.dataAsOf).toBe(
      Date.parse("2026-06-02T09:00:00Z"),
    )
  })
})

describe("an all-accounts report", () => {
  beforeEach(() => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1"), account("act_2")],
    })
    mocks.inventory.mockImplementation(
      ({ adAccountId }: { adAccountId: string }) =>
        Promise.resolve({
          data: [adRow(`${adAccountId}-ad`)],
          truncated: false,
        }),
    )
    mocks.adInsights.mockImplementation(
      ({ adAccountId }: { adAccountId: string }) =>
        Promise.resolve({
          data: [insightRow(`${adAccountId}-ad`, { reach: 70 })],
          truncated: false,
        }),
    )
    mocks.storedSums.mockResolvedValue([storedSum("act_1-ad")])
  })

  test("one account stored and one read is partial, mixed, and as old as the stored read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-06-08T10:10:00Z"))
    useStored("act_1")

    const report = await ready({ adAccountId: undefined })

    const spendOf = (adId: string) =>
      report.rows.find((row) => row.adId === adId)?.spend
    expect(spendOf("act_1-ad")).toBe(12.5)
    expect(spendOf("act_2-ad")).toBe(10)
    expect(report.insights).toEqual({
      coverage: "partial",
      delivery: {
        source: "mixed",
        dataAsOf: Date.parse("2026-06-08T09:00:00Z"),
      },
      isDelayed: false,
      reach: { source: "live" },
    })
  })

  test("both accounts stored is complete, and reach stays null across accounts", async () => {
    mocks.storedStates.mockResolvedValue(
      new Map([
        ["act_1", storedState({ id: "10" })],
        ["act_2", storedState({ id: "20" })],
      ]),
    )
    mocks.storedSums.mockImplementation(
      ({ advertisingAccountId }: { advertisingAccountId: string }) =>
        Promise.resolve([
          storedSum(advertisingAccountId === "10" ? "act_1-ad" : "act_2-ad"),
        ]),
    )

    const report = await ready({ adAccountId: undefined })

    expect(report.insights.coverage).toBe("complete")
    expect(report.totals).toMatchObject({ spend: 25, reach: null })
  })
})

describe("the Overview chart", () => {
  const daily = (overrides: Record<string, unknown> = {}) =>
    getDailyPerformanceReport({
      workspaceId: "1",
      adAccountId: "act_1",
      from: "2026-06-01",
      to: "2026-06-03",
      ...overrides,
    })

  test("a covered range takes its spend per day from the stored days and does not ask Meta for them", async () => {
    // Days a correction made final after they left its window: the chart is not late.
    useStored(
      "act_1",
      storedState({
        coveredToAt: "2027-01-02T00:00:00Z",
        lastCorrectionAt: "2026-12-25T00:00:00Z",
      }),
    )
    mocks.storedDailySpend.mockResolvedValue([
      { localDate: "2026-06-01", spend: "10" },
      { localDate: "2026-06-03", spend: "5.5" },
    ])

    const chart = await daily()

    expect(chart).toMatchObject({
      state: "ready",
      points: [
        { date: "2026-06-01", spend: 10 },
        { date: "2026-06-02", spend: 0 },
        { date: "2026-06-03", spend: 5.5 },
      ],
      insights: {
        coverage: "complete",
        delivery: { source: "stored" },
        isDelayed: false,
      },
    })
    expect(chart).not.toHaveProperty("insights.reach")
    expect(mocks.dailyInsights).not.toHaveBeenCalled()
  })

  test("a range the stored days do not cover reads Meta's daily spend", async () => {
    const chart = await daily()

    expect(chart).toMatchObject({
      state: "ready",
      points: [
        { date: "2026-06-01", spend: 10 },
        { date: "2026-06-02", spend: 0 },
        { date: "2026-06-03", spend: 5.5 },
      ],
      insights: { coverage: "none", delivery: { source: "live" } },
    })
    expect(mocks.dailyInsights).toHaveBeenCalledTimes(1)
  })
})

describe("stored against read numbers", () => {
  // The network's own range-level answers, written by hand, and the same ad's
  // three stored days: the sums of the days are worked out here, apart from
  // the code under test.
  const days = [
    {
      spend: 4,
      impressions: 300,
      clicks: 15,
      link: 9,
      started: 1,
      fresh: 1,
      purchases: 1,
      value: 30,
    },
    {
      spend: 5.5,
      impressions: 450,
      clicks: 20,
      link: 12,
      started: 2,
      fresh: 1,
      purchases: 0,
      value: 0,
    },
    {
      spend: 3,
      impressions: 250,
      clicks: 15,
      link: 9,
      started: 1,
      fresh: 1,
      purchases: 1,
      value: 50,
    },
  ]
  const sum = (pick: (day: (typeof days)[number]) => number) =>
    days.reduce((total, day) => total + pick(day), 0)

  test("the same ad has the same numbers whether the days are stored or read", async () => {
    const networkRow = insightRow("1", {
      spend: 12.5,
      impressions: 1000,
      clicks: 50,
      reach: 80,
      frequency: 12.5,
      ctr: 5,
      cpc: 0.25,
      cpm: 12.5,
      linkClicks: 30,
      linkCtr: 3,
      linkCpc: 12.5 / 30,
      conversationsStarted: 4,
      newMessagingConversations: 3,
      leads: null,
      purchases: 2,
      purchaseValue: 80,
      purchaseRoas: 6.4,
      comments: null,
    })
    mocks.adInsights.mockResolvedValue({ data: [networkRow], truncated: false })
    mocks.accountInsights.mockResolvedValue({
      data: [{ ...networkRow, ad_id: undefined }],
      truncated: false,
    })
    const live = await ready()

    mocks.kv.clear()
    mocks.swr.clear()
    useStored()
    mocks.storedSums.mockResolvedValue([
      storedSum("1", {
        spend: String(sum((day) => day.spend)),
        impressions: String(sum((day) => day.impressions)),
        clicksAll: String(sum((day) => day.clicks)),
        linkClicks: String(sum((day) => day.link)),
        messagingConversationsStarted: String(sum((day) => day.started)),
        newMessagingConversations: String(sum((day) => day.fresh)),
        purchases: String(sum((day) => day.purchases)),
        purchaseValue: String(sum((day) => day.value)),
      }),
    ])
    const stored = await ready()

    const [liveRow] = live.rows
    const [storedRow] = stored.rows
    for (const key of [
      "spend",
      "impressions",
      "clicks",
      "reach",
      "frequency",
      "ctr",
      "cpc",
      "cpm",
      "linkClicks",
      "linkCtr",
      "linkCpc",
      "messagingConversationsStarted",
      "newMessagingConversations",
      "purchases",
      "purchaseValue",
      "purchaseRoas",
    ] as const) {
      expect(storedRow?.[key], key).toBeCloseTo(liveRow?.[key] as number, 6)
    }
    expect(storedRow?.leads).toBeNull()
    expect(storedRow?.comments).toBeNull()
    for (const key of ["spend", "impressions", "clicks", "reach"] as const) {
      expect(stored.totals[key], key).toBeCloseTo(live.totals[key] as number, 6)
    }
  })
})

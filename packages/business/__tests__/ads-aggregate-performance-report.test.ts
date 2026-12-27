import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  adRow,
  countsOf,
  insightRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// getAdPerformanceReport without `adAccountId`: one report over every ad account
// of a currency. Account grouping and defaults, the one-account delegation,
// concurrency, the row and account bounds, partial failure, per-account gates,
// the account list in the key and inbox mode over the union.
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
import type { AdPerformanceReportInput } from "../src/ads-analytics/ad-performance-report-schema"
import { MAX_AGGREGATE_ACCOUNTS } from "../src/ads-analytics/report-account-scope"

const MINUTE = 60_000

type Call = { adAccountId: string }

/** Every account has the one ad `<account>-ad` with spend 10 and an account total of spend 12, reach 500. */
function defaultAccountData() {
  mocks.inventory.mockImplementation(({ adAccountId }: Call) =>
    Promise.resolve({ data: [adRow(`${adAccountId}-ad`)], truncated: false }),
  )
  mocks.adInsights.mockImplementation(({ adAccountId }: Call) =>
    Promise.resolve({
      data: [insightRow(`${adAccountId}-ad`)],
      truncated: false,
    }),
  )
  mocks.accountInsights.mockImplementation(() =>
    Promise.resolve({
      data: [
        insightRow("x", {
          spend: 12,
          impressions: 200,
          clicks: 10,
          reach: 500,
          conversationsStarted: 3,
        }),
      ],
      truncated: false,
    }),
  )
}

const request = (overrides: Partial<AdPerformanceReportInput> = {}) =>
  getAdPerformanceReport({
    workspaceId: "1",
    from: "2026-06-01",
    to: "2026-06-07",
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

const useAccounts = (...accounts: ReturnType<typeof account>[]) => {
  mocks.sources.current = sourcesOf({ accounts })
}

const usd = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => account(`act_${from + i}`))

beforeEach(() => {
  resetAdsReportMocks()
  useAccounts(...usd(3))
  mocks.details.mockResolvedValue({
    id: "act_1",
    name: "Acme",
    currency: "USD",
    timezoneName: "Asia/Ho_Chi_Minh",
    accountStatus: 1,
  })
  defaultAccountData()
  mocks.inboxes.mockResolvedValue([
    { id: "11", channel: "whatsapp", integrationId: "901" },
  ])
})

afterEach(() => {
  vi.useRealTimers()
})

const idsOf = (report: Ready) => report.adAccounts?.map((a) => a.id)

describe("which accounts a report without adAccountId covers", () => {
  test("the currency with the most accounts, else the alphabetically first; availableCurrencies lists them all", async () => {
    useAccounts(
      account("act_1", "USD"),
      account("act_2", "USD"),
      account("act_3", "EUR"),
      account("act_4", "VND"),
    )
    const majority = await ready()
    expect(majority.currency).toBe("USD")
    expect(idsOf(majority)).toEqual(["act_1", "act_2"])
    expect(majority.availableCurrencies).toEqual(["EUR", "USD", "VND"])
    expect(majority.adAccount).toBeNull()

    useAccounts(
      account("act_1", "USD"),
      account("act_2", "USD"),
      account("act_3", "EUR"),
      account("act_4", "EUR"),
    )
    mocks.sources.current = {
      ...(mocks.sources.current as object),
      sourcesFingerprint: "fp2",
    }
    const tie = await ready()
    expect(tie.currency).toBe("EUR")
    expect(idsOf(tie)).toEqual(["act_3", "act_4"])
  })

  test("every account of one build shares one request scope, so credentials are loaded once", async () => {
    useAccounts(...usd(5))

    await ready()

    expect(mocks.requestScope).toHaveBeenCalledTimes(1)
  })

  test("an explicit currency picks its group; a currency nobody uses is adAccountNotFound, never all accounts", async () => {
    useAccounts(
      account("act_1", "USD"),
      account("act_2", "USD"),
      account("act_3", "EUR"),
      account("act_4", "EUR"),
      account("act_5", "EUR"),
    )

    expect((await ready({ currency: "USD" })).currency).toBe("USD")
    expect(await request({ currency: "JPY" })).toEqual({
      state: "adAccountNotFound",
    })
    expect(mocks.inventory).toHaveBeenCalledTimes(2)
  })

  test("no account at all keeps the existing states: reconnect when every source needs it, an unavailable list is providerUnavailable, else adAccountNotFound (a healthy connection with no ad account)", async () => {
    mocks.sources.current = { ...sourcesOf() }
    expect(await request()).toEqual({ state: "adAccountNotFound" })

    mocks.sources.current = { ...sourcesOf(), accountsComplete: false }
    expect(await request()).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })

    mocks.sources.current = {
      ...sourcesOf(),
      sources: [
        { kind: "workspace", label: null, health: "reconnectRequired" },
      ],
    }
    expect(await request()).toEqual({ state: "reconnectRequired" })
  })

  test("an explicit adAccountId still reports that one account, as before", async () => {
    const report = await ready({ adAccountId: "act_2" })

    expect(report.adAccount).toMatchObject({ id: "act_2", currency: "USD" })
    expect(report.adAccounts).toBeUndefined()
    expect(report.rows.map((row) => row.adAccountId)).toEqual(["act_2"])
    expect(mocks.inventory).toHaveBeenCalledTimes(1)
  })

  test("a group of exactly one account shares the single-account snapshot: same id, no Meta call, reach kept", async () => {
    useAccounts(
      account("act_1", "USD"),
      account("act_2", "EUR"),
      account("act_3", "EUR"),
    )
    const single = await ready({ adAccountId: "act_1" })
    const inventoryCalls = mocks.inventory.mock.calls.length

    const grouped = await ready({ currency: "USD" })

    expect(grouped.snapshotId).toBe(single.snapshotId)
    expect(grouped.adAccount).toMatchObject({ id: "act_1" })
    expect(grouped.adAccounts).toBeUndefined()
    expect(grouped.totals.reach).toBe(500)
    expect(mocks.inventory).toHaveBeenCalledTimes(inventoryCalls)
  })
})

describe("input", () => {
  test.each([
    "usd",
    "US",
    "USDD",
    "",
  ])("currency %j is not an ISO 4217 code and is rejected", (currency) => {
    expect(() => request({ currency })).toThrow()
  })

  test("adAccountId stays checked when present", () => {
    expect(() => request({ adAccountId: "123" })).toThrow()
  })
})

describe("the union build", () => {
  test("sums the account totals, recomputes the ratios, nulls reach and tags each row with its account", async () => {
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "act_1-ad", conversations: 1 },
        { adId: "act_3-ad", conversations: 2 },
        { adId: null, conversations: 4 },
      ]),
    )

    const report = await ready({ sortBy: "name", sortDirection: "asc" })

    // 3 accounts x (spend 12, impressions 200, clicks 10, started 3).
    expect(report.totals).toEqual({
      spend: 36,
      impressions: 600,
      reach: null,
      clicks: 30,
      ctr: 5,
      cpc: 36 / 30,
      cpm: 60,
      messagingConversationsStarted: 9,
      conversations: 3,
      costPerConversation: 12,
      // Added in PR 3: not read in this fixture, so null (never 0); frequency is never summed.
      frequency: null,
      linkClicks: null,
      linkCtr: null,
      linkCpc: null,
      newMessagingConversations: null,
      leads: null,
      purchases: null,
      purchaseValue: null,
      purchaseRoas: null,
      comments: null,
    })
    expect(report.rows.map((row) => [row.adId, row.adAccountId])).toEqual([
      ["act_1-ad", "act_1"],
      ["act_2-ad", "act_2"],
      ["act_3-ad", "act_3"],
    ])
    expect(report.unattributed).toEqual({ conversations: 4 })
    expect(report.adAccounts?.every((a) => a.included)).toBe(true)
    expect(report.warnings).toEqual([])
  })

  test("reads at most 3 accounts at a time", async () => {
    useAccounts(...usd(8))
    let active = 0
    let peak = 0
    mocks.inventory.mockImplementation(async ({ adAccountId }: Call) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return { data: [adRow(`${adAccountId}-ad`)], truncated: false }
    })

    const report = await ready()

    expect(report.adAccounts).toHaveLength(8)
    expect(peak).toBe(3)
  })

  test("one funnel call counts every ad, one lookup per account that needs it", async () => {
    mocks.adInsights.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: [
          insightRow(`${adAccountId}-ad`),
          insightRow(`${adAccountId}-gone`),
        ],
        truncated: false,
      }),
    )
    mocks.lookup.mockImplementation(({ adIds }: { adIds: string[] }) =>
      Promise.resolve(
        adIds.map((id) => ({ id, name: id, effective_status: "ARCHIVED" })),
      ),
    )

    await ready()

    expect(mocks.funnel).toHaveBeenCalledTimes(1)
    expect(mocks.funnel.mock.calls[0][0].adIds).toBeUndefined()
    expect(mocks.lookup).toHaveBeenCalledTimes(3)
  })

  test("buckets conversations in the accounts' shared timezone, else the workspace's", async () => {
    expect((await ready()).timezone).toBe("Asia/Ho_Chi_Minh")
    expect(mocks.funnel.mock.calls[0][0].since).toEqual(
      new Date("2026-05-31T17:00:00.000Z"),
    )

    useAccounts(
      account("act_1", "USD", "Asia/Tokyo"),
      account("act_2", "USD", "Europe/Paris"),
    )
    mocks.sources.current = {
      ...(mocks.sources.current as object),
      sourcesFingerprint: "fp2",
    }
    expect((await ready()).timezone).toBe("America/New_York")
    expect(mocks.funnel.mock.calls[1][0].since).toEqual(
      new Date("2026-06-01T04:00:00.000Z"),
    )
  })

  test("the account list is part of the key: a different set of accounts is a new snapshot", async () => {
    const first = await ready()
    useAccounts(...usd(4))

    const second = await ready()

    expect(second.snapshotId).not.toBe(first.snapshotId)
    expect(idsOf(second)).toEqual(["act_1", "act_2", "act_3", "act_4"])
  })
})

describe("bounds", () => {
  test("more ad accounts in the currency than the cap is tooLarge, nothing is read", async () => {
    useAccounts(...usd(MAX_AGGREGATE_ACCOUNTS + 1))

    expect(await request()).toEqual({ state: "tooLarge", reason: "tooManyAds" })
    expect(mocks.inventory).not.toHaveBeenCalled()
  })

  test("the cap itself still reports", async () => {
    useAccounts(...usd(MAX_AGGREGATE_ACCOUNTS))

    expect((await ready()).adAccounts).toHaveLength(MAX_AGGREGATE_ACCOUNTS)
  })

  test("once the union of ads passes 10,000 the remaining accounts are not read: tooLarge, no funnel call", async () => {
    useAccounts(...usd(5))
    mocks.inventory.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: Array.from({ length: 6000 }, (_, i) =>
          adRow(`${adAccountId}-${i}`),
        ),
        truncated: false,
      }),
    )
    mocks.adInsights.mockResolvedValue({ data: [], truncated: false })

    expect(await request()).toEqual({ state: "tooLarge", reason: "tooManyAds" })
    // The 3 reads in flight finish; the 4th and 5th accounts are never started.
    expect(mocks.inventory).toHaveBeenCalledTimes(3)
    expect(mocks.funnel).not.toHaveBeenCalled()
  })
})

describe("partial failure", () => {
  const permissionMissing = () =>
    outcome({
      status: "exhausted",
      attempts: [{ reason: "permissionMissing" }],
    })
  const providerDown = () =>
    outcome({
      status: "stopped",
      category: "providerUnavailable",
      error: new Error("meta down"),
    })

  const failAccount = (id: string, failure: () => Error) => {
    const inner = mocks.inventory.getMockImplementation()
    mocks.inventory.mockImplementation((call: Call) => {
      if (call.adAccountId === id) {
        throw failure()
      }
      return inner?.(call)
    })
  }

  test.each([
    ["an account without access", permissionMissing, "adAccountNotFound"],
    [
      "a provider error with nothing older to serve",
      providerDown,
      "providerUnavailable",
    ],
  ])("%s is left out, listed, warned about and not in the sums", async (_name, failure, reason) => {
    failAccount("act_2", failure)

    const report = await ready()

    expect(report.adAccounts).toEqual([
      expect.objectContaining({ id: "act_1", included: true }),
      expect.objectContaining({ id: "act_2", included: false, reason }),
      expect.objectContaining({ id: "act_3", included: true }),
    ])
    expect(report.warnings).toEqual([{ code: "providerUnavailable" }])
    expect(report.totals.spend).toBe(24)
    expect(report.rows.map((row) => row.adAccountId)).not.toContain("act_2")
  })

  test("a partial snapshot is fresh for 60 seconds only, then the missing account is tried again", async () => {
    vi.useFakeTimers({ now: Date.now() })
    failAccount("act_2", providerDown)
    const first = await ready()
    expect((await ready()).snapshotId).toBe(first.snapshotId)

    await vi.advanceTimersByTimeAsync(61 * 1000)
    mocks.inventory.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({ data: [adRow(`${adAccountId}-ad`)], truncated: false }),
    )
    const second = await ready()

    expect(second.snapshotId).not.toBe(first.snapshotId)
    expect(second.adAccounts?.every((a) => a.included)).toBe(true)
    expect(second.warnings).toEqual([])
  })

  test("a complete snapshot keeps the usual 15 minutes", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()

    await vi.advanceTimersByTimeAsync(10 * MINUTE)

    expect((await ready()).snapshotId).toBe(first.snapshotId)
  })

  test("a temporary failure with an older aggregate to serve serves it as stale instead of leaving the account out", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    for (const key of mocks.swr.keys()) {
      if (key.startsWith("ads:report:account-insights:")) {
        mocks.staleSwr.add(key)
      }
    }
    mocks.accountInsights.mockImplementation(({ adAccountId }: Call) => {
      if (adAccountId === "act_2") {
        throw providerDown()
      }
      return Promise.resolve({ data: [insightRow("x")], truncated: false })
    })

    const report = await ready()

    expect(report).toMatchObject({
      snapshotId: first.snapshotId,
      isStale: true,
      warnings: [{ code: "providerUnavailable" }],
    })
  })

  test("an account behind its own throttle gate is left out as accountThrottled; the others are read", async () => {
    mocks.kv.set("ads:throttle:meta:ads_insights:act:act_2", {
      value: "true",
      expiresAt: null,
    })

    const report = await ready()

    expect(report.adAccounts).toEqual([
      expect.objectContaining({ id: "act_1", included: true }),
      expect.objectContaining({
        id: "act_2",
        included: false,
        reason: "accountThrottled",
      }),
      expect.objectContaining({ id: "act_3", included: true }),
    ])
    expect(
      mocks.adInsights.mock.calls.map(([call]) => call.adAccountId).sort(),
    ).toEqual(["act_1", "act_3"])
  })

  test.each([
    [
      "no account has access",
      permissionMissing,
      { state: "adAccountNotFound" },
    ],
    [
      "every account fails temporarily",
      providerDown,
      { state: "unavailable", reason: "providerUnavailable" },
    ],
  ])("when %s the report is the existing failure state", async (_name, failure, expected) => {
    mocks.inventory.mockImplementation(() => {
      throw failure()
    })

    expect(await request()).toEqual(expected)
  })

  test("accounts that all need a reconnect answer reconnectRequired", async () => {
    mocks.inventory.mockImplementation(() => {
      throw outcome({
        status: "exhausted",
        attempts: [{ reason: "tokenInvalid" }],
      })
    })

    expect(await request()).toEqual({ state: "reconnectRequired" })
  })
})

describe("inbox mode over the union", () => {
  test("keeps the ads with conversations in the inboxes, sums those rows, skips the account totals and filters the funnel by the integrations", async () => {
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "act_1-ad", conversations: 2 },
        { adId: "act_3-ad", conversations: 5 },
      ]),
    )

    const report = await ready({ inboxIds: ["11"] })

    expect(report.rows.map((row) => row.adId).sort()).toEqual([
      "act_1-ad",
      "act_3-ad",
    ])
    expect(report.totals).toMatchObject({
      spend: 20,
      conversations: 7,
      reach: null,
    })
    expect(report.inboxes).toEqual([
      { id: "11", channel: "whatsapp", integrationId: "901" },
    ])
    expect(mocks.accountInsights).not.toHaveBeenCalled()
    expect(mocks.funnel.mock.calls[0][0]).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901"],
    })
  })
})

describe("ads outside every account of the report", () => {
  test("their conversations are reported apart, never in a row or the totals", async () => {
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "act_1-ad", conversations: 2 },
        { adId: "agency-ad", conversations: 6 },
      ]),
    )

    const report = await ready()

    expect(report.otherAds).toEqual({
      conversations: 6,
      ads: [{ adId: "agency-ad", conversations: 6 }],
    })
    expect(report.rows.map((row) => row.adId)).not.toContain("agency-ad")
    expect(report.totals.conversations).toBe(2)
  })
})

describe("incomplete account discovery", () => {
  const incomplete = (...accounts: ReturnType<typeof account>[]) => {
    mocks.sources.current = {
      ...sourcesOf({ accounts }),
      accountsComplete: false,
    }
  }

  test("is reported: warning, accountsComplete false, a group of one stays an aggregate, fresh for 60 seconds", async () => {
    vi.useFakeTimers({ now: Date.now() })
    incomplete(account("act_1"))

    const first = await ready()

    expect(first).toMatchObject({
      adAccount: null,
      accountsComplete: false,
      warnings: [{ code: "providerUnavailable" }],
    })
    expect(idsOf(first)).toEqual(["act_1"])
    expect(mocks.details).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(30_000)
    expect((await ready()).snapshotId).toBe(first.snapshotId)
    await vi.advanceTimersByTimeAsync(31_000)
    expect((await ready()).snapshotId).not.toBe(first.snapshotId)
  })

  test("a currency nobody listed may belong to the missing source: unavailable, not not-found", async () => {
    incomplete(account("act_1", "USD"))

    expect(await request({ currency: "EUR" })).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })

  test("complete discovery has no accountsComplete field", async () => {
    expect(await ready()).not.toHaveProperty("accountsComplete")
  })
})

describe("partial snapshots and the budget", () => {
  test("an older PARTIAL snapshot is not served as the stale answer: the missing account is tried again", async () => {
    vi.useFakeTimers({ now: Date.now() })
    mocks.kv.set("ads:throttle:meta:ads_insights:act:act_2", {
      value: "true",
      expiresAt: null,
    })
    const first = await ready()
    await vi.advanceTimersByTimeAsync(61 * 1000)

    const second = await ready()

    expect(second.snapshotId).not.toBe(first.snapshotId)
    expect(second.isStale).toBe(false)
    expect(second.adAccounts?.[1]).toMatchObject({ included: false })
  })

  test("an account left out after a failed status lookup does not use the ad budget", async () => {
    mocks.inventory.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: Array.from(
          { length: adAccountId === "act_3" ? 100 : 6000 },
          (_, i) => adRow(`${adAccountId}-${i}`),
        ),
        truncated: false,
      }),
    )
    // act_2's ads are only in its insights: its status lookup runs, and fails.
    mocks.adInsights.mockImplementation(({ adAccountId }: Call) =>
      Promise.resolve({
        data: adAccountId === "act_2" ? [insightRow("act_2-extra")] : [],
        truncated: false,
      }),
    )
    mocks.lookup.mockImplementation(() => {
      throw outcome({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("meta down"),
      })
    })

    const report = await ready()

    expect(report.adAccounts).toEqual([
      expect.objectContaining({ id: "act_1", included: true }),
      expect.objectContaining({ id: "act_2", included: false }),
      expect.objectContaining({ id: "act_3", included: true }),
    ])
  })
})

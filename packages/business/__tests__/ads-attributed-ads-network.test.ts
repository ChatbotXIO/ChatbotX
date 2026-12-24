import { beforeEach, describe, expect, test, vi } from "vitest"
import { ConversionsRequestError } from "../src/conversions/errors"

const mocks = vi.hoisted(() => ({
  openReportSources: vi.fn(),
  resolveReportAccountScope: vi.fn(),
  serveAdReportSnapshot: vi.fn(),
  serveCampaignSnapshot: vi.fn(),
}))

vi.mock("../src/ads-analytics/report-opening", () => ({
  openReportSources: mocks.openReportSources,
}))
vi.mock(
  "../src/ads-analytics/report-account-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../src/ads-analytics/report-account-scope")
    >()),
    resolveReportAccountScope: mocks.resolveReportAccountScope,
  }),
)
vi.mock("../src/ads-analytics/ad-performance-report", () => ({
  serveAdReportSnapshot: mocks.serveAdReportSnapshot,
}))
vi.mock("../src/ads-analytics/campaign-performance-report", () => ({
  serveCampaignSnapshot: mocks.serveCampaignSnapshot,
}))

const { readNetworkData } = await import(
  "../src/ads-attribution/attributed-ads-network"
)

const days = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-03T00:00:00Z"),
  firstDay: "2026-12-01",
  lastDay: "2026-12-02",
}
type Health = "connected" | "reconnectRequired" | "temporarilyUnavailable"
const healthySources = (
  accounts: { id: string; currency: string }[],
  health: Health[] = ["connected"],
) => ({
  accounts,
  accountsComplete: true,
  sources: health.map((entry) => ({ kind: "workspace", health: entry })),
})
const read = (network?: "meta" | "google" | "tiktok") =>
  readNetworkData({ workspaceId: "1", days, network })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.openReportSources.mockResolvedValue({
    sources: healthySources([{ id: "act_1", currency: "USD" }]),
  })
  mocks.resolveReportAccountScope.mockResolvedValue({
    scope: { kind: "account", adAccountId: "act_1" },
  })
  mocks.serveAdReportSnapshot.mockResolvedValue({
    snapshot: { builtAt: 0, currency: "USD", timezone: "UTC", rows: [] },
  })
  mocks.serveCampaignSnapshot.mockResolvedValue({
    failure: { state: "notConnected" },
  })
})

describe("readNetworkData", () => {
  test("reads Meta over the whole days with no inbox or channel, Google per campaign, TikTok not yet", async () => {
    const data = await read()

    expect(mocks.openReportSources).toHaveBeenCalledWith({
      workspaceId: "1",
      network: "meta",
      from: "2026-12-01",
      to: "2026-12-02",
    })
    expect(data.coverage.map((entry) => [entry.network, entry.state])).toEqual([
      ["meta", "connected"],
      ["google", "notConnected"],
      ["tiktok", "unavailable"],
    ])
    expect(data.coverage[0]).toMatchObject({ dataLevel: "ad", isStale: false })
    expect(data.coverage[2]?.reason).toBe("notSupported")
  })

  test("a throttled, stale or throwing network is that network's state, never an error", async () => {
    mocks.serveAdReportSnapshot.mockResolvedValue({
      snapshot: { builtAt: 0, currency: "USD", timezone: "UTC", rows: [] },
      staleFailure: {
        state: "unavailable",
        reason: "appThrottled",
        retryAfterSeconds: 60,
      },
    })
    mocks.serveCampaignSnapshot.mockRejectedValue(new Error("boom"))

    const data = await read()

    expect(data.coverage[0]).toMatchObject({
      state: "connected",
      isStale: true,
      retryAfterSeconds: 60,
    })
    expect(data.coverage[1]).toMatchObject({
      network: "google",
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })

  test("a range Meta no longer keeps is `rangeTooOld` for Meta only", async () => {
    mocks.openReportSources.mockRejectedValue(
      new ConversionsRequestError("rangeTooOld"),
    )

    const data = await read("meta")

    expect(data.coverage).toEqual([
      expect.objectContaining({
        network: "meta",
        state: "unavailable",
        reason: "rangeTooOld",
      }),
    ])
    expect(data.metaAds).toEqual([])
    expect(mocks.serveCampaignSnapshot).not.toHaveBeenCalled()
  })

  test("a Meta reconnect failure is passed on as the reason", async () => {
    mocks.openReportSources.mockResolvedValue({
      failure: { state: "reconnectRequired" },
    })

    const data = await read("meta")

    expect(data.coverage[0]).toMatchObject({
      state: "unavailable",
      reason: "reconnectRequired",
    })
  })

  test("reads every Meta currency group through its own snapshot; each row keeps its currency", async () => {
    const account = (id: string, currency: string) => ({ id, currency })
    const sources = healthySources([
      account("act_1", "USD"),
      account("act_2", "USD"),
      account("act_3", "VND"),
    ])
    mocks.openReportSources.mockResolvedValue({ sources })
    mocks.resolveReportAccountScope.mockResolvedValue({
      scope: { kind: "account", adAccountId: "act_3" },
    })
    mocks.serveAdReportSnapshot.mockImplementation(
      (input: { currency: string }) => {
        const isVnd = input.currency === "VND"
        return {
          snapshot: {
            builtAt: isVnd ? 1000 : 2000,
            currency: input.currency,
            timezone: isVnd ? "Asia/Ho_Chi_Minh" : "UTC",
            rows: [{ adId: isVnd ? "vnd-ad" : "usd-ad" }],
          },
        }
      },
    )

    const data = await read("meta")

    expect(mocks.resolveReportAccountScope).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "VND" }),
      sources,
    )
    expect(data.metaAds.map((row) => [row.adId, row.currency])).toEqual([
      ["usd-ad", "USD"],
      ["vnd-ad", "VND"],
    ])
    expect(data.coverage[0]).toMatchObject({
      state: "connected",
      timezone: "UTC",
      dataAsOf: new Date(1000).toISOString(),
    })
  })

  test("excluded accounts, an incomplete account list or a failed currency make Meta partial", async () => {
    mocks.serveAdReportSnapshot.mockResolvedValue({
      snapshot: {
        builtAt: 0,
        currency: "USD",
        timezone: "UTC",
        rows: [],
        adAccounts: [
          { id: "act_1", included: true },
          { id: "act_2", included: false, reason: "accountThrottled" },
        ],
      },
    })
    expect((await read("meta")).coverage[0]).toMatchObject({
      state: "partial",
      reason: "accountThrottled",
      excludedAccountCount: 1,
    })

    mocks.serveAdReportSnapshot.mockResolvedValue({
      snapshot: {
        builtAt: 0,
        currency: "USD",
        timezone: "UTC",
        rows: [],
        accountsComplete: false,
      },
    })
    expect((await read("meta")).coverage[0]).toMatchObject({
      state: "partial",
      reason: "providerUnavailable",
      excludedAccountCount: 0,
    })

    mocks.openReportSources.mockResolvedValue({
      sources: healthySources([
        { id: "act_1", currency: "USD" },
        { id: "act_2", currency: "USD" },
        { id: "act_3", currency: "EUR" },
      ]),
    })
    mocks.serveAdReportSnapshot.mockResolvedValue({
      snapshot: { builtAt: 0, currency: "USD", timezone: "UTC", rows: [] },
    })
    mocks.resolveReportAccountScope.mockImplementation(
      async (input: { currency: string }) =>
        input.currency === "EUR"
          ? { failure: { state: "reconnectRequired" } }
          : { scope: { kind: "account", adAccountId: "act_1" } },
    )
    expect((await read("meta")).coverage[0]).toMatchObject({
      state: "partial",
      reason: "reconnectRequired",
      excludedAccountCount: 1,
    })
  })

  test("an expired connection that may hold other accounts makes Meta partial with an unknown count", async () => {
    mocks.openReportSources.mockResolvedValue({
      sources: healthySources(
        [{ id: "act_1", currency: "USD" }],
        ["connected", "reconnectRequired"],
      ),
    })

    expect((await read("meta")).coverage[0]).toMatchObject({
      state: "partial",
      reason: "reconnectRequired",
      excludedAccountCount: 0,
    })
  })

  test("each currency group is guarded alone: a group over the account limit or a thrown read leaves only its accounts out", async () => {
    const accounts = [
      ...Array.from({ length: 51 }, (_, index) => ({
        id: `act_usd_${index}`,
        currency: "USD",
      })),
      { id: "act_eur", currency: "EUR" },
      { id: "act_gbp", currency: "GBP" },
    ]
    mocks.openReportSources.mockResolvedValue({
      sources: healthySources(accounts),
    })
    mocks.resolveReportAccountScope.mockImplementation(
      (input: { currency: string }) => {
        if (input.currency === "USD") {
          return { failure: { state: "tooLarge", reason: "tooManyAds" } }
        }
        if (input.currency === "GBP") {
          throw new Error("boom")
        }
        return { scope: { kind: "account", adAccountId: "act_eur" } }
      },
    )
    mocks.serveAdReportSnapshot.mockResolvedValue({
      snapshot: {
        builtAt: 0,
        currency: "EUR",
        timezone: "Europe/Paris",
        rows: [{ adId: "eur-ad" }],
      },
    })

    const data = await read("meta")

    expect(data.metaAds.map((row) => [row.adId, row.currency])).toEqual([
      ["eur-ad", "EUR"],
    ])
    expect(data.coverage[0]).toMatchObject({
      state: "partial",
      reason: "tooManyAds",
      excludedAccountCount: 52,
      timezone: "Europe/Paris",
    })
  })
})

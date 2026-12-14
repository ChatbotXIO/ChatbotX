import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  workspaceFind: vi.fn(),
  aggregateRange: vi.fn(),
  aggregateLive: vi.fn(),
  inFlightMeta: vi.fn(),
  inFlightAds: vi.fn(),
  googleStats: vi.fn(),
  countByClassification: vi.fn(),
  findByInbox: vi.fn(),
  listByInboxIds: vi.fn(),
  googleSetup: vi.fn(),
  credential: vi.fn(),
  ownerId: vi.fn(),
  tiktokCounts: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  conversionStatRepository: { aggregateRange: mocks.aggregateRange },
  conversionEventRepository: {
    aggregateLive: mocks.aggregateLive,
    aggregateInFlightMetaCapi: mocks.inFlightMeta,
    aggregateInFlightAdsConversion: mocks.inFlightAds,
  },
  conversionDestinationRepository: {
    countByClassification: mocks.countByClassification,
  },
  metaCapiDestinationRepository: {
    findByInbox: mocks.findByInbox,
    listByInboxIds: mocks.listByInboxIds,
  },
  tiktokEventsRepository: { countByDayAndStatus: mocks.tiktokCounts },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: {
    find: mocks.workspaceFind,
    findById: mocks.workspaceFind,
  },
}))
vi.mock("../src/google-ads/stats", () => ({
  getGoogleAdsDayCounts: mocks.googleStats,
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: mocks.googleSetup,
  },
}))
vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: { resolveForOwner: mocks.credential },
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: mocks.ownerId,
}))

const { conversionsService } = await import("../src/conversions/service")

const statRow = (overrides: object) => ({
  localDate: "2026-12-03",
  event: "purchase",
  source: "autoSend",
  status: "sent",
  currency: "USD",
  count: 1,
  valueSum: "0",
  ...overrides,
})

const googleStats = (days: Record<string, Partial<Record<string, number>>>) =>
  Object.entries(days).map(([date, counts]) => ({
    date,
    counts: {
      pending: 0,
      sending: 0,
      sent: 0,
      processed: 0,
      failed: 0,
      skipped_no_account: 0,
      skipped_expired: 0,
      ...counts,
    },
  }))

beforeEach(() => {
  vi.resetAllMocks()
  // 2026-12-05 01:45 in Kathmandu (+05:45) is still 2026-12-04 in UTC.
  vi.useFakeTimers({ now: new Date("2026-12-04T20:00:00.000Z") })
  mocks.workspaceFind.mockResolvedValue({ timezone: "Asia/Kathmandu" })
  mocks.aggregateRange.mockResolvedValue([])
  mocks.aggregateLive.mockResolvedValue([])
  mocks.inFlightMeta.mockResolvedValue([])
  mocks.inFlightAds.mockResolvedValue([])
  mocks.googleStats.mockResolvedValue(googleStats({}))
  mocks.countByClassification.mockResolvedValue([])
  mocks.listByInboxIds.mockResolvedValue([])
  mocks.tiktokCounts.mockResolvedValue([])
  mocks.googleSetup.mockResolvedValue(null)
  mocks.credential.mockResolvedValue(undefined)
  mocks.ownerId.mockResolvedValue("1")
})

describe("getOverview", () => {
  test("reads the stats and the raw rows over the workspace-local today (the split rule is tested in conversions-stat-window)", async () => {
    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-05",
    })

    // The workspace-local today is the 5th (Kathmandu), the UTC date is the 4th.
    expect(mocks.aggregateRange.mock.calls[0]?.[0]).toMatchObject({
      since: "2026-12-03",
      until: "2026-12-04",
    })
    const live = mocks.aggregateLive.mock.calls[0]?.[0]
    expect(live.since).toEqual(new Date("2026-12-04T18:15:00.000Z"))
    expect(live.until).toEqual(new Date("2026-12-05T18:14:59.999Z"))
  })

  test("rangeDays counts back from today in the workspace time zone, not the caller's", async () => {
    // Kathmandu is already on the 5th while the UTC date (a browser there) is the 4th.
    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      rangeDays: 7,
    })

    expect(overview.range).toMatchObject({
      from: "2026-11-29",
      to: "2026-12-05",
      previous: { from: "2026-11-22", to: "2026-11-28" },
    })
  })

  test("an explicit from wins over rangeDays", async () => {
    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-01",
      rangeDays: 7,
    })

    expect(overview.range.from).toBe("2026-12-01")
  })

  test("totals, purchases, leads and exact value per currency against the previous period", async () => {
    mocks.aggregateRange.mockImplementation(async (input) =>
      input.since === "2026-12-03"
        ? [
            statRow({ count: 2, valueSum: "0.1" }),
            statRow({ count: 1, valueSum: "0.2" }),
            statRow({ event: "lead", currency: "", count: 4 }),
            statRow({ status: "failed", count: 3 }),
            statRow({ currency: "VND", valueSum: "350000", count: 1 }),
          ]
        : [statRow({ count: 5, valueSum: "10" })],
    )
    mocks.aggregateLive.mockResolvedValue([
      {
        event: "purchase",
        source: "autoSend",
        status: "sent",
        currency: "USD",
        count: 1,
        valueSum: "1.7",
      },
    ])

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-05",
    })

    expect(overview.totals.counts).toMatchObject({ sent: 9, failed: 3 })
    expect(overview.totals).toMatchObject({ purchases: 5, leads: 4 })
    expect(overview.totals.values).toEqual(
      expect.arrayContaining([
        { currency: "USD", value: "2" },
        { currency: "VND", value: "350000" },
      ]),
    )
    expect(overview.range.previous).toEqual({
      from: "2026-11-30",
      to: "2026-12-02",
    })
    expect(overview.previousTotals.counts.sent).toBe(5)
  })

  test("the daily series covers every day, today included, and skips rows that are not bucketed by day", async () => {
    mocks.aggregateRange.mockResolvedValue([
      statRow({ localDate: "2026-12-04" }),
    ])
    mocks.aggregateLive.mockResolvedValue([
      {
        event: "lead",
        source: "flow",
        status: "failed",
        currency: "",
        count: 2,
        valueSum: "0",
      },
    ])
    mocks.inFlightMeta.mockResolvedValue([
      {
        event: "Purchase",
        source: "flowStep",
        currency: "",
        count: 7,
        valueSum: "0",
      },
    ])

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-05",
    })

    expect(overview.series.map((point) => point.date)).toEqual([
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ])
    expect(overview.series[1]?.counts.sent).toBe(1)
    expect(overview.series[2]?.counts.failed).toBe(2)
    expect(
      overview.series.reduce((sum, point) => sum + point.counts.queued, 0),
    ).toBe(0)
    // The queued rows still count in the totals and the breakdowns.
    expect(overview.totals.counts.queued).toBe(7)
    expect(
      overview.byEvent.find((entry) => entry.event === "purchase")?.counts
        .queued,
    ).toBe(7)
  })

  test("by event and by source count what each store reports; Google has no such breakdown", async () => {
    mocks.aggregateRange.mockResolvedValue([
      statRow({ count: 3 }),
      statRow({ event: "lead", source: "flow", count: 1 }),
    ])
    mocks.googleStats.mockResolvedValue(
      googleStats({ "2026-12-03": { processed: 10, failed: 1 } }),
    )

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
    })

    expect(overview.byEvent.map((entry) => entry.event)).toEqual([
      "purchase",
      "lead",
    ])
    expect(overview.bySource.map((entry) => entry.source)).toEqual([
      "autoSend",
      "flow",
    ])
    // Google's counts are in the totals and the series.
    expect(overview.totals.counts).toMatchObject({ sent: 14, failed: 1 })
  })

  test("a part that fails is reported in sources[] and the others still answer", async () => {
    mocks.aggregateRange.mockRejectedValue(new Error("boom"))
    mocks.googleStats.mockResolvedValue(
      googleStats({ "2026-12-03": { processed: 2 } }),
    )
    mocks.countByClassification.mockResolvedValue([
      { classification: "ready", count: 3, connected: 3 },
    ])

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
    })

    expect(overview.sources).toEqual([
      { part: "history", status: "error", errorCode: "readFailed" },
      { part: "inFlight", status: "ok" },
      { part: "googleAds", status: "ok" },
      { part: "tiktok", status: "ok" },
      { part: "destinations", status: "ok" },
    ])
    expect(overview.totals.counts.sent).toBe(2)
    expect(overview.destinationStatus?.ready).toBe(3)
  })

  test("TikTok events count by their local day and status, and only when TikTok can match the filters", async () => {
    mocks.tiktokCounts.mockResolvedValue([
      { date: "2026-12-03", status: "sent", count: 5 },
      { date: "2026-12-03", status: "failed", count: 1 },
      { date: "2026-12-03", status: "pending", count: 2 },
    ])

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      platform: "tiktok",
    })

    expect(overview.totals.counts).toMatchObject({
      sent: 5,
      failed: 1,
      queued: 2,
    })
    expect(mocks.tiktokCounts).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        timezone: "Asia/Kathmandu",
      }),
    )
    // Only TikTok was asked for: the Meta and Google stores are not read.
    expect(mocks.aggregateRange).not.toHaveBeenCalled()
    expect(mocks.googleStats).not.toHaveBeenCalled()

    mocks.tiktokCounts.mockClear()
    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      event: "purchase",
    })
    expect(mocks.tiktokCounts).not.toHaveBeenCalled()
  })

  test("each part fails on its own", async () => {
    mocks.googleStats.mockRejectedValue(new Error("google down"))
    mocks.countByClassification.mockRejectedValue(new Error("db"))
    mocks.aggregateRange.mockResolvedValue([statRow({ count: 4 })])

    const overview = await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
    })

    expect(
      overview.sources.map((source) => [source.part, source.status]),
    ).toEqual([
      ["history", "ok"],
      ["inFlight", "ok"],
      ["googleAds", "error"],
      ["tiktok", "ok"],
      ["destinations", "error"],
    ])
    expect(overview.totals.counts.sent).toBe(4)
    expect(overview.destinationStatus).toBeNull()
    expect(overview.connectedDestinations).toBeNull()
  })

  test("the destination status counts are mutually exclusive and include Google Ads", async () => {
    mocks.countByClassification.mockResolvedValue([
      { classification: "ready", count: 8, connected: 8 },
      { classification: "setupNotFinished", count: 1, connected: 1 },
      { classification: "needsAttention", count: 2, connected: 1 },
      { classification: "notConnected", count: 7, connected: 0 },
    ])
    mocks.googleSetup.mockResolvedValue({
      readiness: "needs_reauth",
      integration: {
        id: "3",
        customerId: "123",
        descriptiveName: "Shop",
        currencyCode: "USD",
        auth: {},
        acceptedCustomerDataTerms: null,
        setupError: null,
        conversionActions: [],
        conversionActionsSyncedAt: null,
      },
    })

    const overview = await conversionsService.getOverview({ workspaceId: "1" })

    expect(overview.destinationStatus).toEqual({
      ready: 8,
      needsAttention: 3,
      setupNotFinished: 1,
      waiting: 0,
      notConnected: 7,
      unavailable: 0,
    })
    // 8 ready + 1 unfinished setup + 1 needing attention + Google Ads.
    expect(overview.connectedDestinations).toBe(11)
  })

  test("a workspace whose only destination failed its first connect has none connected", async () => {
    mocks.countByClassification.mockResolvedValue([
      { classification: "needsAttention", count: 1, connected: 0 },
    ])

    const overview = await conversionsService.getOverview({ workspaceId: "1" })

    expect(overview.destinationStatus?.needsAttention).toBe(1)
    expect(overview.connectedDestinations).toBe(0)
  })

  test("filters reach every part, a destination key included", async () => {
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "messenger", integrationId: "9", inboxId: "5" },
    ])

    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      destinationKeys: ["meta:messenger:5"],
      event: "Purchase",
      source: "flow",
    })

    expect(mocks.aggregateRange.mock.calls[0]?.[0]).toMatchObject({
      destinationKeys: ["meta:messenger:5"],
      event: "purchase",
      source: "flow",
    })
    expect(mocks.inFlightMeta.mock.calls[0]?.[0]).toMatchObject({
      integrations: [{ channel: "messenger", integrationId: "9" }],
      rawSources: ["flowStep"],
    })
    // Google events carry no event name or source to filter by.
    expect(mocks.googleStats).not.toHaveBeenCalled()
  })

  test("several destinations narrow every Meta part to those keys, each named once", async () => {
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "messenger", integrationId: "9", inboxId: "5" },
      { channel: "whatsapp", integrationId: "11", inboxId: "6" },
    ])

    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      destinationKeys: [
        "meta:messenger:5",
        "meta:whatsapp:6",
        "meta:messenger:5",
      ],
    })

    expect(mocks.aggregateRange.mock.calls[0]?.[0]).toMatchObject({
      destinationKeys: ["meta:messenger:5", "meta:whatsapp:6"],
    })
    expect(mocks.inFlightMeta.mock.calls[0]?.[0]).toMatchObject({
      integrations: [
        { channel: "messenger", integrationId: "9" },
        { channel: "whatsapp", integrationId: "11" },
      ],
    })
    // One workspace-scoped read for all the named inboxes, not one per key.
    expect(mocks.listByInboxIds).toHaveBeenCalledTimes(1)
    expect(mocks.listByInboxIds).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxIds: ["5", "6"],
    })
    expect(mocks.findByInbox).not.toHaveBeenCalled()
  })

  test("a key whose integration is gone, or whose inbox belongs to another channel, resolves to no integration", async () => {
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "instagram", integrationId: "3", inboxId: "5" },
    ])

    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      destinationKeys: ["meta:messenger:5", "meta:whatsapp:8"],
    })

    // Neither key names a live integration, so no in-flight row can match.
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
  })

  test("only Google keys leave the Meta stores unread, and only Meta keys leave Google unread", async () => {
    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      destinationKeys: ["googleAds:12"],
    })
    expect(mocks.aggregateRange).not.toHaveBeenCalled()
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
    expect(mocks.googleStats).toHaveBeenCalled()
  })

  test.each([
    [["googleAds:12"], ["12"]],
    [["googleAds:disconnected"], [null]],
    [
      ["googleAds:12", "googleAds:disconnected"],
      ["12", null],
    ],
    [
      ["googleAds:disconnected", "googleAds:12"],
      [null, "12"],
    ],
    [undefined, undefined],
  ])("the Google read of destinations %j is narrowed to the accounts %j", async (destinationKeys, accounts) => {
    await conversionsService.getOverview({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      destinationKeys,
    })

    expect(mocks.googleStats).toHaveBeenCalledWith(
      expect.objectContaining({ integrationGoogleAdsIds: accounts }),
    )
  })

  test("more destinations than the limit are refused", async () => {
    await expect(
      conversionsService.getOverview({
        workspaceId: "1",
        destinationKeys: Array.from(
          { length: 51 },
          (_, index) => `meta:messenger:${index}`,
        ),
      }),
    ).rejects.toThrow()
  })

  test.each([
    ["an end before the start", { from: "2026-12-05", to: "2026-12-01" }],
  ])("rejects a range of %s", async (_name, range) => {
    await expect(
      conversionsService.getOverview({ workspaceId: "1", ...range }),
    ).rejects.toMatchObject({ code: "invalidRange" })
  })

  test("a start before the raw history is refused as rangeTooOld", async () => {
    await expect(
      conversionsService.getOverview({
        workspaceId: "1",
        from: "2025-10-01",
        to: "2025-10-05",
      }),
    ).rejects.toMatchObject({ code: "rangeTooOld" })
  })

  test("defaults to the last 30 days ending today in the workspace zone", async () => {
    const overview = await conversionsService.getOverview({ workspaceId: "1" })

    expect(overview.range).toMatchObject({
      from: "2026-11-06",
      to: "2026-12-05",
      timezone: "Asia/Kathmandu",
    })
    expect(overview.series).toHaveLength(30)
  })
})

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  adRow,
  countsOf,
  insightRow,
  mocks,
  outcome,
  resetAdsReportMocks,
  snapshotKeys,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// getAdPerformanceReport for one ad account: the row set, filters/sort/paging, snapshot storage and eviction, every state, and the renewable build lock.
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
import { MAX_LISTED_ADS } from "../src/ads-analytics/ad-performance-report-schema"
import { MAX_SNAPSHOTS_PER_WORKSPACE } from "../src/ads-analytics/ad-performance-snapshot-store"
import { metaInsightsEarliestDay } from "../src/ads-analytics/report-opening"

const MINUTE = 60_000
const request = (overrides: Partial<AdPerformanceReportInput> = {}) =>
  getAdPerformanceReport({
    workspaceId: "1",
    adAccountId: "act_1",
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

beforeEach(() => {
  resetAdsReportMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("row set", () => {
  test("is inventory, insight ids and our ids the account owns; ads without delivery stay with zeros", async () => {
    mocks.inventory.mockResolvedValue({
      data: [adRow("1"), adRow("2", { effective_status: "PAUSED" })],
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1"),
        insightRow("3"),
        insightRow("4"),
        insightRow("5"),
        insightRow("6"),
        insightRow("9"),
      ],
      truncated: false,
    })
    mocks.lookup.mockResolvedValue([
      { id: "3", name: "Old", effective_status: "ARCHIVED" },
      { id: "4", name: "Gone", effective_status: "DELETED" },
      { id: "5", name: "Running", effective_status: "ACTIVE" },
      { id: "6", name: "Stopped", effective_status: "PAUSED" },
    ])
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "3", conversations: 1 },
        { adId: "4", conversations: 3 },
        { adId: null, conversations: 7 },
      ]),
    )

    const report = await ready({
      perPage: 100,
      sortBy: "name",
      sortDirection: "asc",
    })

    const byId = Object.fromEntries(report.rows.map((row) => [row.adId, row]))
    expect(Object.keys(byId).sort()).toEqual(["1", "2", "3", "5", "6", "9"])
    expect(byId["5"]?.status).toBe("active")
    expect(byId["6"]?.status).toBe("paused")
    expect(byId["2"]).toMatchObject({
      hadDelivery: false,
      spend: 0,
      impressions: 0,
      reach: null,
      ctr: null,
      messagingConversationsStarted: null,
      costPerConversation: null,
    })
    expect(byId["9"]?.status).toBe("unknown")
    expect(byId["3"]).toMatchObject({ status: "archived", conversations: 1 })
    // Our counts are asked for every ad, so ads outside the account are not lost;
    // one batched status lookup covers the insight ids the inventory lacks.
    expect(mocks.funnel.mock.calls[0][0].adIds).toBeUndefined()
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    expect(mocks.lookup.mock.calls[0][0].adIds.sort()).toEqual([
      "3",
      "4",
      "5",
      "6",
      "9",
    ])
    expect(report.totals.conversations).toBe(4)
    expect(report.unattributed).toEqual({ conversations: 7 })

    const deleted = await ready({ statuses: ["deleted"] })
    expect(deleted.rows.map((row) => row.adId)).toEqual(["4"])
  })

  test("reach is the account's, never a sum of rows; a ratio with nothing to divide is null", async () => {
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1", { reach: 600 }),
        insightRow("2", { reach: undefined, spend: 0 }),
      ],
      truncated: false,
    })
    mocks.inventory.mockResolvedValue({
      data: [adRow("1"), adRow("2")],
      truncated: false,
    })
    mocks.funnel.mockResolvedValue(countsOf([{ adId: "1", conversations: 4 }]))

    const report = await ready({ perPage: 100 })

    expect(report.totals.reach).toBe(900)
    const rows = Object.fromEntries(report.rows.map((row) => [row.adId, row]))
    expect(rows["1"]).toMatchObject({ reach: 600, costPerConversation: 2.5 })
    expect(rows["2"]).toMatchObject({
      reach: null,
      hadDelivery: true,
      spend: 0,
    })
  })
})

describe("Page identity and cache versions", () => {
  test("every row carries the Page of its ad: the inventory's creative, else the lookup's, else null", async () => {
    mocks.inventory.mockResolvedValue({
      data: [
        adRow("1", { creative: { actor_id: "page-inventory" } }),
        adRow("2"),
      ],
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: [insightRow("1"), insightRow("3"), insightRow("4")],
      truncated: false,
    })
    mocks.lookup.mockResolvedValue([
      { id: "3", name: "Old", creative: { actor_id: "page-lookup" } },
      { id: "4", name: "No creative" },
    ])

    const report = await ready({ perPage: 100 })

    const pageOf = Object.fromEntries(
      report.rows.map((row) => [
        row.adId,
        (row as { pageId?: unknown }).pageId,
      ]),
    )
    expect(pageOf).toEqual({
      "1": "page-inventory",
      "2": null,
      "3": "page-lookup",
      "4": null,
    })
  })

  test("every row carries the id and name of its creative: the inventory's, else the lookup's, else null", async () => {
    mocks.inventory.mockResolvedValue({
      data: [
        adRow("1", { creative: { id: "cr-inv", name: "Inventory creative" } }),
        adRow("2"),
      ],
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: [insightRow("1"), insightRow("3"), insightRow("4")],
      truncated: false,
    })
    mocks.lookup.mockResolvedValue([
      { id: "3", name: "Old", creative: { id: "cr-look", name: "Looked" } },
      { id: "4", name: "No creative" },
    ])

    const report = await ready({ perPage: 100 })

    const creativeOf = Object.fromEntries(
      report.rows.map((row) => [
        row.adId,
        [
          (row as { creativeId?: unknown }).creativeId,
          (row as { creativeName?: unknown }).creativeName,
        ],
      ]),
    )
    expect(creativeOf).toEqual({
      "1": ["cr-inv", "Inventory creative"],
      "2": [null, null],
      "3": ["cr-look", "Looked"],
      "4": [null, null],
    })
  })

  test("the status lookup asks for the Page identity; a lookup that returns fewer ads than asked still builds every row", async () => {
    mocks.inventory.mockResolvedValue({ data: [adRow("1")], truncated: false })
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1"),
        insightRow("gone", {
          ad_name: "Insight name",
          campaign_id: "cg",
          campaign_name: "Insight campaign",
          adset_id: "sg",
          adset_name: "Insight set",
        }),
        insightRow("kept"),
      ],
      truncated: false,
    })
    // Meta does not return a deleted ad: only one of the two asked ids comes back.
    mocks.lookup.mockResolvedValue([{ id: "kept", name: "Kept" }])

    const report = await ready({ perPage: 100 })

    expect(mocks.lookup.mock.calls[0][0]).toMatchObject({
      adIds: expect.arrayContaining(["gone", "kept"]),
      withPageIdentity: true,
    })
    expect(report.rows.map((row) => row.adId).sort()).toEqual([
      "1",
      "gone",
      "kept",
    ])
    const gone = report.rows.find((row) => row.adId === "gone")
    // Live days: the insights row still names the ad and its parents.
    expect(gone).toMatchObject({
      adName: "Insight name",
      campaignId: "cg",
      campaignName: "Insight campaign",
      adSetId: "sg",
      adSetName: "Insight set",
      status: "unknown",
      spend: 10,
    })
  })

  test("the inventory is cached under a versioned key", async () => {
    await ready()

    const inventoryKeys = [...mocks.swr.keys()].filter((key) =>
      key.startsWith("ads:report:inventory"),
    )
    expect(inventoryKeys).toHaveLength(1)
    expect(
      inventoryKeys[0]?.startsWith("ads:report:inventory:v3:1:act_1:"),
    ).toBe(true)
  })

  test.each([
    ["fresh", 0],
    ["stale", 20 * MINUTE],
  ])("a %s snapshot of the previous fields version is never served, even by its explicit id", async (_state, age) => {
    const current = await ready()
    const pointerKey = [...mocks.kv.keys()].find((key) =>
      key.startsWith("ads:report:ptr:"),
    )
    const bodyKey = `ads:report:snap:1:${current.snapshotId}`
    const envelope = JSON.parse(mocks.kv.get(bodyKey)?.value ?? "null") as {
      snapshot: { id: string; builtAt: number }
      keyHash: string
    }
    // The same key of the previous fields version (the harness hashes to `hash:<payload>`).
    const payload = JSON.parse(
      envelope.keyHash.slice("hash:".length),
    ) as unknown[]
    // `reportKeyHash`: the fields version is the ninth part of the key.
    const versionAt = 8
    expect(payload[versionAt]).toBe(10)
    const oldHash = `hash:${JSON.stringify(payload.map((part, at) => (at === versionAt ? 9 : part)))}`
    const oldSnapshot = {
      ...envelope.snapshot,
      id: "old-snapshot",
      builtAt: Date.now() - age,
    }
    mocks.kv.delete(bodyKey)
    mocks.kv.delete(pointerKey ?? "")
    mocks.kv.set("ads:report:snap:1:old-snapshot", {
      value: JSON.stringify({ snapshot: oldSnapshot, keyHash: oldHash }),
      expiresAt: null,
    })
    mocks.kv.set(`ads:report:ptr:${oldHash}`, {
      value: JSON.stringify({
        id: "old-snapshot",
        builtAt: oldSnapshot.builtAt,
      }),
      expiresAt: null,
    })
    const insightCalls = mocks.adInsights.mock.calls.length

    const report = await ready({ snapshotId: "old-snapshot" })

    expect(report.snapshotId).not.toBe("old-snapshot")
    expect(mocks.adInsights.mock.calls.length).toBeGreaterThan(insightCalls)
  })
})

describe("ads outside the account", () => {
  test("their conversations are reported apart, most first, and are in no row, total or unattributed", async () => {
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "1", conversations: 4 },
        { adId: "77", conversations: 2 },
        { adId: "88", conversations: 5 },
        { adId: null, conversations: 3 },
      ]),
    )

    const report = await ready()

    expect(report.otherAds).toEqual({
      conversations: 7,
      ads: [
        { adId: "88", conversations: 5 },
        { adId: "77", conversations: 2 },
      ],
    })
    expect(report.rows.map((row) => row.adId)).toEqual(["1"])
    expect(report.totals.conversations).toBe(4)
    expect(report.unattributed).toEqual({ conversations: 3 })
  })

  test("stay inside the selected inboxes", async () => {
    mocks.funnel.mockResolvedValue(countsOf([{ adId: "77", conversations: 2 }]))

    const report = await ready({ inboxIds: ["11"] })

    expect(mocks.funnel.mock.calls[0][0]).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901"],
    })
    expect(report.otherAds.conversations).toBe(2)
    expect(report.rows).toEqual([])
  })

  test("the list is capped but the sum counts every ad", async () => {
    const many = Array.from({ length: MAX_LISTED_ADS + 5 }, (_, i) => ({
      adId: `x${i}`,
      conversations: i + 1,
    }))
    mocks.funnel.mockResolvedValue(countsOf(many))

    const { otherAds } = await ready()

    expect(otherAds.ads).toHaveLength(MAX_LISTED_ADS)
    expect(otherAds.ads[0]).toEqual({
      adId: `x${MAX_LISTED_ADS + 4}`,
      conversations: MAX_LISTED_ADS + 5,
    })
    expect(otherAds.conversations).toBe(
      many.reduce((sum, ad) => sum + ad.conversations, 0),
    )
  })
})

describe("table controls", () => {
  const manyAds = () => {
    mocks.inventory.mockResolvedValue({
      data: ["1", "2", "3", "4", "5"].map((id) =>
        adRow(
          id,
          id === "4" ? { campaign: { id: "c9", name: "Summer SALE" } } : {},
        ),
      ),
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1", { ctr: 3 }),
        insightRow("2", { ctr: null }),
        insightRow("3", { ctr: 3 }),
        insightRow("4", { ctr: 1 }),
      ],
      truncated: false,
    })
    mocks.funnel.mockResolvedValue(countsOf([{ adId: "3", conversations: 2 }]))
  }

  test("sorts with nulls last in both directions and ties by ad id, then pages", async () => {
    manyAds()
    const asc = await ready({
      sortBy: "ctr",
      sortDirection: "asc",
      perPage: 100,
    })
    const desc = await ready({
      sortBy: "ctr",
      sortDirection: "desc",
      perPage: 100,
    })
    expect(asc.rows.map((row) => row.adId)).toEqual(["4", "1", "3", "2", "5"])
    expect(desc.rows.map((row) => row.adId)).toEqual(["1", "3", "4", "2", "5"])

    const second = await ready({
      sortBy: "ctr",
      sortDirection: "asc",
      perPage: 2,
      page: 2,
    })
    expect(second).toMatchObject({ page: 2, totalCount: 5, pageCount: 3 })
    expect(second.rows.map((row) => row.adId)).toEqual(["3", "2"])
  })

  test("search, conversations-only and status filters narrow the table, never the cards or the Meta calls", async () => {
    manyAds()
    const all = await ready()
    const searched = await ready({ search: "summer sale" })
    const withConversations = await ready({ withConversationsOnly: true })
    const paused = await ready({ statuses: ["paused"] })

    expect(searched.rows.map((row) => row.adId)).toEqual(["4"])
    expect(withConversations.rows.map((row) => row.adId)).toEqual(["3"])
    expect(paused.totalCount).toBe(0)
    for (const report of [searched, withConversations, paused]) {
      expect(report.totals).toEqual(all.totals)
    }
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
  })
})

describe("funnel range", () => {
  test("is the account timezone's days as UTC instants, across a DST change, while Meta gets the date keys", async () => {
    const report = await ready({ from: "2026-03-07", to: "2026-03-08" })
    expect(report.timezone).toBe(report.adAccount?.timezone)

    const { since, until } = mocks.funnel.mock.calls[0][0]
    expect(since.toISOString()).toBe("2026-03-07T05:00:00.000Z")
    // 2026-03-08 is the 23-hour spring-forward day in New York.
    expect(until.toISOString()).toBe("2026-03-09T03:59:59.999Z")
    expect(mocks.adInsights.mock.calls[0]?.[0]).toMatchObject({
      since: "2026-03-07",
      until: "2026-03-08",
    })
  })

  test("asks for every channel unless one is chosen", async () => {
    await ready()
    await ready({ conversationChannel: "whatsapp" })

    expect(mocks.funnel.mock.calls[0]?.[0]).toMatchObject({ allChannels: true })
    expect(mocks.funnel.mock.calls[1]?.[0]).toMatchObject({
      channel: "whatsapp",
    })
    expect(mocks.funnel.mock.calls[1]?.[0].allChannels).toBeUndefined()
  })
})

describe("inboxIds", () => {
  const inboxIds = ["12", "11"]

  test("counts conversations once, by the inboxes' integrations of their channel", async () => {
    const report = await ready({ inboxIds })

    expect(mocks.funnel).toHaveBeenCalledTimes(1)
    expect(mocks.inboxes).toHaveBeenCalledTimes(1)
    const call = mocks.funnel.mock.calls[0]?.[0]
    expect(call).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901", "902"],
    })
    expect(call.allChannels).toBeUndefined()
    expect(report.inboxes).toEqual([
      { id: "12", channel: "whatsapp", integrationId: "902" },
      { id: "11", channel: "whatsapp", integrationId: "901" },
    ])
  })

  test("keeps only the ads with conversations in the inboxes, sums them and recomputes the ratios", async () => {
    mocks.inventory.mockResolvedValue({
      data: [adRow("1"), adRow("2"), adRow("3")],
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: [
        insightRow("1", { spend: 10, impressions: 100, clicks: 5 }),
        insightRow("2", { spend: 30, impressions: 300, clicks: 10 }),
        insightRow("3", { spend: 50, impressions: 500, clicks: 50 }),
      ],
      truncated: false,
    })
    mocks.funnel.mockResolvedValue(
      countsOf([
        { adId: "1", conversations: 2 },
        { adId: "2", conversations: 0 },
        { adId: "3", conversations: 3 },
        { adId: null, conversations: 4 },
      ]),
    )

    const report = await ready({ inboxIds })

    expect(report.rows.map((row) => row.adId).sort()).toEqual(["1", "3"])
    expect(report.totals).toMatchObject({
      spend: 60,
      impressions: 600,
      clicks: 55,
      reach: null,
      ctr: (55 / 600) * 100,
      cpc: 60 / 55,
      cpm: (60 / 600) * 1000,
      conversations: 5,
      costPerConversation: 12,
    })
    expect(report.unattributed).toEqual({ conversations: 4 })
  })

  test("does not read the account-level insights, which cover ads outside the inboxes", async () => {
    await ready({ inboxIds })

    expect(mocks.accountInsights).not.toHaveBeenCalled()
  })

  test("the inboxes are part of the snapshot key, in any order", async () => {
    await ready()
    await ready({ inboxIds: ["11"] })
    await ready({ inboxIds: ["11", "12"] })
    await ready({ inboxIds: ["12", "11"] })

    // No selection, {11}, {11, 12}; the reordered selection reuses the snapshot.
    expect(mocks.adInsights).toHaveBeenCalledTimes(3)
    expect(mocks.funnel).toHaveBeenCalledTimes(3)
  })

  test.each([
    ["an unknown or foreign id", ["11", "99"], undefined],
    ["inboxes of several channels", ["11", "13"], undefined],
    ["a conversationChannel that differs", ["11"], "messenger"],
  ] as const)("%s is a 400 invalidInboxIds before any read", async (_name, ids, conversationChannel) => {
    mocks.inboxes.mockResolvedValue([
      { id: "11", channel: "whatsapp", integrationId: "901" },
      { id: "13", channel: "messenger", integrationId: "903" },
    ])

    await expect(
      request({ inboxIds: [...ids], conversationChannel }),
    ).rejects.toMatchObject({ key: "invalidInboxIds" })
    expect(mocks.funnel).not.toHaveBeenCalled()
    expect(mocks.details).not.toHaveBeenCalled()
  })

  test("an empty list is rejected by the schema, never read as every inbox", () => {
    expect(() => request({ inboxIds: [] })).toThrow()
    expect(mocks.inboxes).not.toHaveBeenCalled()
  })

  test("a request without inboxIds never resolves inboxes and keeps the all-channels funnel", async () => {
    const report = await ready()

    expect(mocks.inboxes).not.toHaveBeenCalled()
    expect(report.inboxes).toBeUndefined()
    expect(mocks.funnel.mock.calls[0]?.[0]).toMatchObject({ allChannels: true })
    expect(mocks.accountInsights).toHaveBeenCalledTimes(1)
  })
})

describe("snapshots", () => {
  test("a snapshot is built once for concurrent requests and reused by its id", async () => {
    const [a, b, c] = await Promise.all([ready(), ready(), ready()])
    expect(new Set([a.snapshotId, b.snapshotId, c.snapshotId]).size).toBe(1)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)

    const paged = await ready({ snapshotId: a.snapshotId, page: 2 })
    expect(paged.snapshotId).toBe(a.snapshotId)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
  })

  test("an id is only honoured for its own key: another range, another workspace or an expired id gets a new snapshot", async () => {
    const first = await ready()

    const otherRange = await ready({
      snapshotId: first.snapshotId,
      to: "2026-06-08",
    })
    const otherWorkspace = await ready({
      snapshotId: first.snapshotId,
      workspaceId: "2",
    })
    expect(otherRange.snapshotId).not.toBe(first.snapshotId)
    expect(otherWorkspace.snapshotId).not.toBe(first.snapshotId)
    expect(mocks.adInsights).toHaveBeenCalledTimes(3)

    vi.useFakeTimers({ now: Date.now() })
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    const expired = await ready({ snapshotId: first.snapshotId })
    expect(expired.snapshotId).not.toBe(first.snapshotId)
  })

  test("a changed sources fingerprint makes old snapshots unreachable, even one still building", async () => {
    const first = await ready()

    mocks.sources.current = sourcesOf({ sourcesFingerprint: "fp2" })
    const second = await ready({ snapshotId: first.snapshotId })
    expect(second.snapshotId).not.toBe(first.snapshotId)

    // A build under the old fingerprint that finishes now lands under its own key.
    let release: () => void = () => undefined
    mocks.adInsights.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ data: [insightRow("1")], truncated: false })
        }),
    )
    mocks.sources.current = sourcesOf({ sourcesFingerprint: "fp3" })
    const inFlight = request({ to: "2026-06-09" })
    await vi.waitFor(() => expect(mocks.adInsights).toHaveBeenCalledTimes(3))
    mocks.sources.current = sourcesOf({ sourcesFingerprint: "fp4" })
    const current = await ready({ to: "2026-06-09" })
    release()
    await inFlight
    const after = await ready({ to: "2026-06-09" })
    expect(after.snapshotId).toBe(current.snapshotId)
  })

  test("keeps at most 40 snapshots per workspace, oldest evicted, and drops them after the retention", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const firstDay = 1
    const dayKey = (day: number) =>
      new Date(Date.UTC(2026, 4, day)).toISOString().slice(0, 10)
    const first = await ready({ from: dayKey(firstDay), to: dayKey(firstDay) })
    for (let day = 2; day <= MAX_SNAPSHOTS_PER_WORKSPACE + 2; day++) {
      // Fast enough to stay inside the retention, slow enough for the build budget.
      await vi.advanceTimersByTimeAsync(7000)
      await ready({ from: dayKey(day), to: dayKey(day) })
    }

    expect(snapshotKeys()).toHaveLength(MAX_SNAPSHOTS_PER_WORKSPACE)
    expect(mocks.kv.has(`ads:report:snap:1:${first.snapshotId}`)).toBe(false)
    const rebuilt = await ready({
      from: dayKey(firstDay),
      to: dayKey(firstDay),
    })
    expect(rebuilt.snapshotId).not.toBe(first.snapshotId)

    await vi.advanceTimersByTimeAsync(61 * MINUTE)
    expect(snapshotKeys()).toHaveLength(0)
  })

  test("limits builds per workspace; a cached snapshot is not a build", async () => {
    const dayKey = (day: number) =>
      new Date(Date.UTC(2026, 4, day)).toISOString().slice(0, 10)
    for (let day = 1; day <= 10; day++) {
      await ready({ from: dayKey(day), to: dayKey(day) })
    }
    await ready({ from: dayKey(1), to: dayKey(1) })

    expect(await request({ from: dayKey(11), to: dayKey(11) })).toEqual({
      state: "unavailable",
      reason: "rateLimited",
      retryAfterSeconds: 60,
    })
  })
})

describe("too large", () => {
  const cachedNothing = () => {
    expect(snapshotKeys()).toHaveLength(0)
    expect(
      [...mocks.kv.keys()].filter((key) => key.startsWith("ads:report:ptr:")),
    ).toHaveLength(0)
  }

  test("a range over 366 days is refused before anything is read", async () => {
    expect(await request({ from: "2026-01-01", to: "2027-01-02" })).toEqual({
      state: "tooLarge",
      reason: "rangeTooLong",
    })
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })

  describe("range bounds", () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test("366 inclusive days is accepted", async () => {
      expect(
        (await request({ from: "2025-12-15", to: "2026-12-15" })).state,
      ).not.toBe("tooLarge")
    })

    test("367 inclusive days is rangeTooLong", async () => {
      expect(await request({ from: "2025-12-14", to: "2026-12-15" })).toEqual({
        state: "tooLarge",
        reason: "rangeTooLong",
      })
    })

    test("a start older than 37 months is rangeTooOld, before any read", async () => {
      await expect(
        request({ from: "2023-11-14", to: "2023-11-20" }),
      ).rejects.toMatchObject({
        code: "rangeTooOld",
        message: expect.stringContaining("37 months"),
      })
      expect(mocks.resolveSources).not.toHaveBeenCalled()
    })

    test("a start exactly 37 months back is accepted", async () => {
      expect(
        (await request({ from: "2023-11-15", to: "2023-11-20" })).state,
      ).not.toBe("tooLarge")
    })
  })

  test.each([
    [
      "the ad inventory",
      () => mocks.inventory.mockResolvedValue({ data: [], truncated: true }),
    ],
    [
      "the ad insights",
      () => mocks.adInsights.mockResolvedValue({ data: [], truncated: true }),
    ],
  ])("%s past its bound is tooManyAds and nothing is cached", async (_name, arrange) => {
    arrange()
    expect(await request()).toEqual({ state: "tooLarge", reason: "tooManyAds" })
    cachedNothing()
  })

  test("the union of inventory and other insight ads past the bound is tooManyAds before any lookup or funnel read", async () => {
    mocks.inventory.mockResolvedValue({
      data: Array.from({ length: 6000 }, (_, i) => adRow(`inv${i}`)),
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({
      data: Array.from({ length: 6000 }, (_, i) => insightRow(`ins${i}`)),
      truncated: false,
    })

    expect(await request()).toEqual({ state: "tooLarge", reason: "tooManyAds" })
    expect(mocks.lookup).not.toHaveBeenCalled()
    expect(mocks.funnel).not.toHaveBeenCalled()
    cachedNothing()
  })

  test("with no ads to look up, a blocked ads_management gate does not fail the report", async () => {
    mocks.inventory.mockResolvedValue({ data: [adRow("1")], truncated: false })
    mocks.adInsights.mockResolvedValue({
      data: [insightRow("1")],
      truncated: false,
    })
    mocks.lookup.mockRejectedValue(
      outcome({ status: "blocked", gate: "account" }),
    )

    await ready()
    expect(mocks.lookup).not.toHaveBeenCalled()
  })

  test("a snapshot over 8 MiB is tooMuchData and nothing is cached", async () => {
    const name = "x".repeat(1024 * 1024)
    mocks.inventory.mockResolvedValue({
      data: Array.from({ length: 9 }, (_, i) => adRow(String(i + 1), { name })),
      truncated: false,
    })
    expect(await request()).toEqual({
      state: "tooLarge",
      reason: "tooMuchData",
    })
    cachedNothing()
  })
})

describe("states", () => {
  const gateFor = (gate: "account" | "app") =>
    outcome({ status: "blocked", gate })
  const rows: [string, Record<string, unknown>, Record<string, unknown>][] = [
    [
      "every candidate lacks access",
      {
        status: "exhausted",
        attempts: [
          { reason: "permissionMissing" },
          { reason: "permissionMissing" },
        ],
      },
      { state: "adAccountNotFound" },
    ],
    [
      "a dead token among the failures",
      {
        status: "exhausted",
        attempts: [{ reason: "permissionMissing" }, { reason: "tokenInvalid" }],
      },
      { state: "reconnectRequired" },
    ],
    [
      "an unusable source",
      { status: "exhausted", attempts: [{ reason: "sourceUnusable" }] },
      { state: "reconnectRequired" },
    ],
    [
      "a gate",
      { status: "blocked", gate: "account" },
      { state: "unavailable", reason: "accountThrottled" },
    ],
    [
      "the app gate",
      { status: "blocked", gate: "app" },
      { state: "unavailable", reason: "appThrottled" },
    ],
    [
      "too much data from Meta",
      { status: "stopped", category: "dataTooLarge", error: new Error("x") },
      { state: "tooLarge", reason: "tooMuchData" },
    ],
    [
      "a throttle answer",
      {
        status: "stopped",
        category: "accountThrottled",
        retryAfterSeconds: 120,
        error: new Error("x"),
      },
      {
        state: "unavailable",
        reason: "accountThrottled",
        retryAfterSeconds: 120,
      },
    ],
    [
      "an outage",
      {
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("x"),
      },
      { state: "unavailable", reason: "providerUnavailable" },
    ],
    [
      "an invalid request",
      { status: "stopped", category: "invalidRequest", error: new Error("x") },
      { state: "unavailable", reason: "providerUnavailable" },
    ],
  ]

  test("no sources at all is notConnected without a Graph call", async () => {
    mocks.sources.current = sourcesOf({ sources: [] })
    expect(await request()).toEqual({ state: "notConnected" })
    expect(mocks.details).not.toHaveBeenCalled()
  })

  test("sources that are all dead are reconnectRequired", async () => {
    mocks.sources.current = sourcesOf({
      sources: [
        { kind: "workspace", label: null, health: "reconnectRequired" },
      ],
      candidatesFor: () => [],
    })
    expect(await request()).toEqual({ state: "reconnectRequired" })
  })

  test.each(
    rows,
  )("on a cold cache, %s is the state the table says", async (_name, readOutcome, expected) => {
    mocks.adInsights.mockRejectedValue(outcome(readOutcome))
    expect(await request()).toEqual(expected)
    expect(snapshotKeys()).toHaveLength(0)
  })

  test("on a warm cache a throttle or outage serves the last snapshot as stale with a warning", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const fresh = await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.accountInsights.mockRejectedValue(gateFor("account"))

    const stale = await ready()

    expect(stale).toMatchObject({
      snapshotId: fresh.snapshotId,
      isStale: true,
      warnings: [{ code: "accountThrottled" }],
    })
  })

  test("reconnect and not-found are never answered with stale data", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.accountInsights.mockRejectedValue(
      outcome({ status: "exhausted", attempts: [{ reason: "tokenInvalid" }] }),
    )
    expect(await request()).toEqual({ state: "reconnectRequired" })
  })

  test("a source that needs a reconnect is a warning on a ready report", async () => {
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
    const report = await ready()
    expect(report.warnings).toEqual([{ code: "someSourcesNeedReconnect" }])
    expect(report.sources[1]).toEqual({
      kind: "channel",
      channel: "messenger",
      integrationId: "9",
      label: "Page",
      health: "reconnectRequired",
    })
  })
})

describe("build lock", () => {
  test("a build longer than the lock's TTL keeps it renewed and the waiter gets the winner's snapshot", async () => {
    vi.useFakeTimers({ now: Date.now() })
    mocks.adInsights.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ data: [insightRow("1")], truncated: false }),
            45_000,
          ),
        ),
    )

    const winner = request()
    await vi.advanceTimersByTimeAsync(1000)
    const waiter = request()
    await vi.advanceTimersByTimeAsync(40_000)
    const lockKey = [...mocks.kv.keys()].find((key) =>
      key.startsWith("ads:report:lock:"),
    )
    expect(lockKey && mocks.kv.get(lockKey)).toBeDefined()
    await vi.advanceTimersByTimeAsync(10_000)

    const [a, b] = (await Promise.all([winner, waiter])) as Ready[]
    expect(a.snapshotId).toBe(b.snapshotId)
    expect(mocks.adInsights).toHaveBeenCalledTimes(1)
  })

  test("a waiter gives up after 60 seconds with unavailable", async () => {
    vi.useFakeTimers({ now: Date.now() })
    mocks.adInsights.mockImplementation(() => new Promise(() => undefined))

    request().catch(() => undefined)
    await vi.advanceTimersByTimeAsync(1000)
    const waiter = request()
    await vi.advanceTimersByTimeAsync(61_000)

    expect(await waiter).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })
})

describe("metaInsightsEarliestDay", () => {
  test.each([
    ["2026-12-15", "2023-11-15"],
    ["2026-03-31", "2023-02-28"],
    ["2027-03-31", "2024-02-29"],
    ["2026-01-01", "2022-12-01"],
  ])("%s -> %s", (today, earliest) => {
    expect(metaInsightsEarliestDay(new Date(`${today}T12:00:00.000Z`))).toBe(
      earliest,
    )
  })
})

describe("input and failures outside Meta", () => {
  test("a range two years back is a normal report: the conversion-event history is not read", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") })

    const report = await ready({ from: "2024-12-01", to: "2024-12-07" })

    expect(report.rows).toHaveLength(1)
    expect(mocks.funnel).toHaveBeenCalledTimes(1)
  })

  test("a Redis failure on the lock or its release does not fail the report", async () => {
    mocks.failing.add("claimKey")
    expect((await ready()).rows).toHaveLength(1)

    mocks.failing.clear()
    mocks.failing.add("releaseKeyIfOwner")
    expect((await ready({ to: "2026-06-08" })).rows).toHaveLength(1)
  })

  test("any other failure is unavailable, not a thrown error", async () => {
    mocks.resolveSources.mockRejectedValue(new Error("database down"))
    expect(await request()).toEqual({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })

  test("a stale snapshot served because builds are rate limited carries the rateLimited warning", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const first = await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.kv.set("ads:report:build-rate:1", {
      value: "10",
      expiresAt: Date.now() + MINUTE,
    })

    const stale = await ready()

    expect(stale).toMatchObject({
      snapshotId: first.snapshotId,
      isStale: true,
      warnings: [{ code: "rateLimited", retryAfterSeconds: 60 }],
    })
  })
})

describe("snapshot storage limits", () => {
  test("keeps a workspace under its byte cap, evicting the oldest snapshots", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const name = "x".repeat(1024 * 1024)
    mocks.inventory.mockResolvedValue({
      data: Array.from({ length: 7 }, (_, i) => adRow(String(i + 1), { name })),
      truncated: false,
    })
    const built: Ready[] = []
    for (const to of ["03", "04", "05", "06", "07"]) {
      built.push(await ready({ to: `2026-06-${to}` }))
      await vi.advanceTimersByTimeAsync(1000)
    }

    // Five ~7 MiB snapshots do not fit in 32 MiB: the oldest are gone, the newest stays.
    expect(snapshotKeys().length).toBeLessThan(5)
    expect(mocks.kv.has(`ads:report:snap:1:${built[0]?.snapshotId}`)).toBe(
      false,
    )
    expect(mocks.kv.has(`ads:report:snap:1:${built[4]?.snapshotId}`)).toBe(true)
  })

  test("waiting for a rebuild does not re-read the stale snapshot body on every poll", async () => {
    vi.useFakeTimers({ now: Date.now() })
    await ready()
    await vi.advanceTimersByTimeAsync(16 * MINUTE)
    mocks.bodyReads.count = 0
    mocks.adInsights.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ data: [insightRow("1")], truncated: false }),
            20_000,
          ),
        ),
    )

    const winner = request()
    await vi.advanceTimersByTimeAsync(1000)
    const waiter = request()
    await vi.advanceTimersByTimeAsync(25_000)
    await Promise.all([winner, waiter])

    // Two initial lookups and the fresh read once the winner is done, not ~40 polls.
    expect(mocks.bodyReads.count).toBeLessThanOrEqual(6)
  })
})

describe("account identity", () => {
  test("an account the sources list is not read for its details", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [account("act_1", "EUR", "Asia/Tokyo")],
    })

    const report = await ready()

    expect(report.adAccount).toEqual({
      id: "act_1",
      name: "Account act_1",
      currency: "EUR",
      timezone: "Asia/Tokyo",
    })
    expect(mocks.details).not.toHaveBeenCalled()
  })
})

describe("list inputs", () => {
  test.each([
    ["one value", "11", ["901"]],
    ["a comma list", "11,12", ["901", "902"]],
    ["an array", ["11", "12"], ["901", "902"]],
  ])("inboxIds as %s", async (_name, inboxIds, integrationIds) => {
    await ready({ inboxIds: inboxIds as never })

    expect(mocks.funnel).toHaveBeenCalledWith(
      expect.objectContaining({ integrationIds }),
    )
  })

  test("statuses as a comma list", async () => {
    mocks.inventory.mockResolvedValue({
      data: [adRow("1"), adRow("2", { effective_status: "PAUSED" })],
      truncated: false,
    })
    mocks.adInsights.mockResolvedValue({ data: [], truncated: false })

    const report = await ready({ statuses: "paused,rejected" as never })

    expect(report.rows.map((row) => row.adId)).toEqual(["2"])
  })
})

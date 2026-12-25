import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  countConversations: vi.fn(),
  countPhones: vi.fn(),
  countOrders: vi.fn(),
  getCountedSince: vi.fn(),
  findSettings: vi.fn(),
  listTimezones: vi.fn(),
  listInboxes: vi.fn(),
}))

vi.mock(
  "@chatbotx.io/database/repositories/advertising-attribution-fact",
  () => ({
    advertisingAttributionFactRepository: {
      countConversationsByBucket: mocks.countConversations,
      countPhonesByBucket: mocks.countPhones,
      countOrdersByBucket: mocks.countOrders,
    },
  }),
)
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: { get: mocks.getCountedSince },
}))
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: mocks.findSettings },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  workspaceRepository: { listTimezones: mocks.listTimezones },
  inboxRepository: { listIdentitiesByIds: mocks.listInboxes },
}))

const { getAdsTimeReport } = await import("../src/ads-attribution/time-report")

const COUNTED_SINCE = "2026-12-02T00:00:00.000Z"
const range = {
  workspaceId: "1",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-04T00:00:00Z",
  bucket: "day" as const,
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listTimezones.mockResolvedValue([{ id: "1", timezone: "UTC" }])
  mocks.getCountedSince.mockResolvedValue(COUNTED_SINCE)
  mocks.findSettings.mockResolvedValue(null)
  mocks.countConversations.mockResolvedValue([])
  mocks.countPhones.mockResolvedValue([])
  mocks.countOrders.mockResolvedValue([])
})

describe("getAdsTimeReport", () => {
  test("before counting started every number is null with explicit coverage, and nothing is read", async () => {
    mocks.getCountedSince.mockResolvedValue(undefined)

    const report = await getAdsTimeReport(range)

    expect(report.countedSince).toBeNull()
    for (const metrics of [...report.buckets, report.totals]) {
      expect(metrics).toMatchObject({
        conversationsFromAds: null,
        organicConversations: null,
        allConversations: null,
        phonesFromAds: null,
        coverage: { countedSince: null, complete: false },
      })
    }
    expect(mocks.countConversations).not.toHaveBeenCalled()
    expect(mocks.countPhones).not.toHaveBeenCalled()
  })

  test("per message phone totals are the sum of the buckets", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.countPhones.mockResolvedValue([
      { bucket: 1, count: 2 },
      { bucket: 3, count: 3 },
    ])

    const report = await getAdsTimeReport({
      ...range,
      phoneCountMode: "perMessage",
    })

    expect(report.totals.phonesFromAds).toBe(5)
  })

  test("a bucket that begins before the retention cutoff is not counted even when counting started earlier", async () => {
    mocks.getCountedSince.mockResolvedValue("2020-01-01T00:00:00.000Z")

    const report = await getAdsTimeReport({
      workspaceId: "1",
      from: "2024-01-01T00:00:00Z",
      to: "2024-01-03T00:00:00Z",
      bucket: "day",
    })

    expect(report.buckets.map((bucket) => bucket.coverage.complete)).toEqual([
      false,
      false,
    ])
    expect(report.totals.allConversations).toBeNull()
    expect(mocks.countConversations).not.toHaveBeenCalled()
  })

  test("a bucket that begins before countedSince is null, the later ones are counted, and totals are null", async () => {
    mocks.countConversations.mockResolvedValue([
      { bucket: 1, state: "attributed", network: "meta", count: 3 },
      { bucket: 2, state: "organic", network: null, count: 5 },
    ])
    mocks.countPhones.mockResolvedValue([{ bucket: 1, count: 2 }])

    const report = await getAdsTimeReport(range)

    expect(report.buckets.map((bucket) => bucket.coverage.complete)).toEqual([
      false,
      true,
      true,
    ])
    expect(report.buckets[0]?.conversationsFromAds).toBeNull()
    expect(report.buckets[1]).toMatchObject({
      conversationsFromAds: [{ network: "meta", count: 3 }],
      organicConversations: 0,
      allConversations: 3,
      phonesFromAds: 2,
    })
    expect(report.buckets[2]).toMatchObject({
      conversationsFromAds: [],
      organicConversations: 5,
      allConversations: 5,
      phonesFromAds: 0,
    })
    expect(report.totals.allConversations).toBeNull()
    // Only the counted buckets are read, and no whole-range phone pass is asked for.
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({
        starts: [
          new Date("2026-12-02T00:00:00Z"),
          new Date("2026-12-03T00:00:00Z"),
        ],
        withTotals: false,
      }),
    )
  })

  test("conversation totals are the sum of the buckets, distinct phone totals their own pass", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.countConversations.mockResolvedValue([
      { bucket: 1, state: "attributed", network: "meta", count: 1 },
      { bucket: 2, state: "attributed", network: "meta", count: 1 },
      { bucket: 2, state: "attributed", network: "google", count: 4 },
      { bucket: 3, state: "organic", network: null, count: 7 },
    ])
    // One contact captured a phone in two days: each day counts it, the range once.
    mocks.countPhones.mockResolvedValue([
      { bucket: 1, count: 1 },
      { bucket: 2, count: 1 },
      { bucket: null, count: 1 },
    ])

    const report = await getAdsTimeReport({
      ...range,
      phoneCountMode: "perContact",
    })

    expect(report.totals).toMatchObject({
      conversationsFromAds: [
        { network: "google", count: 4 },
        { network: "meta", count: 2 },
      ],
      organicConversations: 7,
      allConversations: 13,
      phonesFromAds: 1,
      coverage: { countedSince: "2026-11-01T00:00:00.000Z", complete: true },
    })
    expect(report.buckets.map((bucket) => bucket.phonesFromAds)).toEqual([
      1, 1, 0,
    ])
    expect(mocks.countPhones).toHaveBeenCalledWith(
      expect.objectContaining({ withTotals: true }),
      "perContact",
    )
  })

  test("a network filter leaves organic and all conversations null and is passed down", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.countConversations.mockResolvedValue([
      { bucket: 1, state: "attributed", network: "google", count: 2 },
    ])

    const report = await getAdsTimeReport({ ...range, network: "google" })

    expect(report.buckets[0]).toMatchObject({
      conversationsFromAds: [{ network: "google", count: 2 }],
      organicConversations: null,
      allConversations: null,
    })
    expect(report.totals.organicConversations).toBeNull()
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({ network: "google" }),
    )
  })

  test("a tracking-link customer counts for its network, and a network filter on it is accepted", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.countConversations.mockResolvedValue([
      { bucket: 1, state: "attributed", network: "zalo", count: 3 },
    ])

    const report = await getAdsTimeReport({ ...range, network: "zalo" })

    expect(report.buckets[0]?.conversationsFromAds).toEqual([
      { network: "zalo", count: 3 },
    ])
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({ network: "zalo" }),
    )
  })

  test("the phone mode is the request's, else the workspace's, else per ad click", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")

    const unset = await getAdsTimeReport(range)
    mocks.findSettings.mockResolvedValue({
      phoneCountMode: "perMessage",
      metaAdAccountIds: null,
      tiktokAdvertiserIds: null,
    })
    const saved = await getAdsTimeReport(range)
    const override = await getAdsTimeReport({
      ...range,
      phoneCountMode: "perContact",
    })

    expect(unset.phoneCountMode).toBe("perAdClick")
    expect(saved.phoneCountMode).toBe("perMessage")
    expect(override.phoneCountMode).toBe("perContact")
  })

  test("buckets are cut in the workspace timezone", async () => {
    mocks.listTimezones.mockResolvedValue([
      { id: "1", timezone: "Asia/Ho_Chi_Minh" },
    ])

    const report = await getAdsTimeReport({
      ...range,
      from: "2026-12-01T17:00:00Z",
      to: "2026-12-03T17:00:00Z",
    })

    expect(report.timezone).toBe("Asia/Ho_Chi_Minh")
    expect(report.buckets.map((bucket) => bucket.start)).toEqual([
      "2026-12-01T17:00:00.000Z",
      "2026-12-02T17:00:00.000Z",
    ])
  })

  test("channel and inbox filters are passed down; a foreign inbox is refused before any read", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.listInboxes.mockResolvedValue([{ id: "11" }, { id: "12" }])

    await getAdsTimeReport({
      ...range,
      channel: "telegram",
      inboxIds: ["11", "12"],
    })

    expect(mocks.listInboxes).toHaveBeenCalledWith({
      workspaceId: "1",
      ids: ["11", "12"],
    })
    expect(mocks.countConversations).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "telegram", inboxIds: ["11", "12"] }),
    )

    mocks.countConversations.mockClear()
    mocks.listInboxes.mockResolvedValue([{ id: "11" }])
    await expect(
      getAdsTimeReport({ ...range, inboxIds: ["11", "99"] }),
    ).rejects.toMatchObject({ key: "invalidInboxIds" })
    expect(mocks.countConversations).not.toHaveBeenCalled()
  })

  test("a range the schema forbids never reaches the database", async () => {
    await expect(
      getAdsTimeReport({
        ...range,
        from: "2026-12-04T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      }),
    ).rejects.toThrow()
    await expect(
      getAdsTimeReport({ ...range, to: "2028-01-01T00:00:00Z" }),
    ).rejects.toThrow()
    await expect(
      getAdsTimeReport({
        ...range,
        to: "2027-01-02T00:00:00Z",
        bucket: "hour",
      }),
    ).rejects.toThrow()
    expect(mocks.countConversations).not.toHaveBeenCalled()
  })
})

describe("getAdsTimeReport orders", () => {
  const ORDERS_SINCE = "2026-12-03T00:00:00.000Z"

  const orderRow = (overrides: Record<string, unknown> = {}) => ({
    bucket: 1,
    network: "meta",
    currency: "USD",
    newOrders: 10,
    closedOrders: 6,
    unknownOrders: 2,
    revenue: "600",
    ...overrides,
  })

  const withOrderMarker = () => {
    mocks.getCountedSince.mockImplementation((key: string) =>
      Promise.resolve(
        key === "adsAttribution.ordersCountedSince"
          ? ORDERS_SINCE
          : COUNTED_SINCE,
      ),
    )
  }

  test("orders have their own start: a bucket counted for conversations can still be unknown for orders", async () => {
    withOrderMarker()

    const report = await getAdsTimeReport(range)

    expect(report.buckets.map((bucket) => bucket.coverage.complete)).toEqual([
      false,
      true,
      true,
    ])
    expect(
      report.buckets.map((bucket) => bucket.orderCoverage.complete),
    ).toEqual([false, false, true])
    expect(report.buckets[1]?.newOrders).toBeNull()
    expect(report.buckets[2]?.newOrders).toBe(0)
    expect(report.totals.newOrders).toBeNull()
    expect(report.buckets[2]?.orderCoverage.countedSince).toBe(ORDERS_SINCE)
  })

  test("before orders were counted every order number is null and nothing is read", async () => {
    mocks.getCountedSince.mockImplementation((key: string) =>
      Promise.resolve(
        key === "adsAttribution.ordersCountedSince" ? null : COUNTED_SINCE,
      ),
    )

    const report = await getAdsTimeReport(range)

    for (const metrics of [...report.buckets, report.totals]) {
      expect(metrics).toMatchObject({
        newOrders: null,
        closeRate: null,
        revenueByCurrency: null,
        orderCoverage: { countedSince: null, complete: false },
      })
    }
    expect(mocks.countOrders).not.toHaveBeenCalled()
    expect(report.buckets[1]?.conversationsFromAds).toEqual([])
  })

  test("only the buckets counted for orders are read, with their starts", async () => {
    withOrderMarker()

    await getAdsTimeReport(range)

    expect(mocks.countOrders).toHaveBeenCalledOnce()
    expect(mocks.countOrders.mock.calls[0]?.[0].starts).toEqual([
      new Date("2026-12-03T00:00:00.000Z"),
    ])
  })

  test("an order row lands on the bucket it names, counted from the first bucket read", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.countOrders.mockResolvedValue([
      orderRow({ bucket: 1, newOrders: 4 }),
      orderRow({ bucket: 3, newOrders: 6 }),
    ])

    const report = await getAdsTimeReport(range)

    expect(report.buckets.map((bucket) => bucket.newOrders)).toEqual([4, 0, 6])
  })

  test("the filters are passed to the order read like the others", async () => {
    mocks.getCountedSince.mockResolvedValue("2026-11-01T00:00:00.000Z")
    mocks.listInboxes.mockResolvedValue([{ id: "5" }])

    await getAdsTimeReport({
      ...range,
      network: "meta",
      channel: "whatsapp",
      inboxIds: ["5"],
    })

    expect(mocks.countOrders.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "1",
      network: "meta",
      channel: "whatsapp",
      inboxIds: ["5"],
    })
  })
})

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  countFunnelByAd: vi.fn(),
  countFunnelByDayAndAd: vi.fn(),
  countAdsByStatus: vi.fn(),
  findInboxIds: vi.fn(),
  listAdsExportRows: vi.fn(),
  countConversionEventsByAd: vi.fn(),
  countConversionEventsByDayAndAd: vi.fn(),
  countByCapiStatus: vi.fn(),
  findBackfillState: vi.fn(),
  findByOrigin: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  listPendingExportRows: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionEventRepository: {
    countFunnelByAd: mocks.countFunnelByAd,
    countFunnelByDayAndAd: mocks.countFunnelByDayAndAd,
    countAdsByStatus: mocks.countAdsByStatus,
    findInboxIds: mocks.findInboxIds,
    listAdsExportRows: mocks.listAdsExportRows,
    findBackfillState: mocks.findBackfillState,
    findByOrigin: mocks.findByOrigin,
  },
  adsConversionEventRepository: {
    findWorkspaceEvent: mocks.findWorkspaceEvent,
    listPendingExportRows: mocks.listPendingExportRows,
    countConversionEventsByAd: mocks.countConversionEventsByAd,
    countConversionEventsByDayAndAd: mocks.countConversionEventsByDayAndAd,
    countByCapiStatus: mocks.countByCapiStatus,
  },
}))

const {
  readAdsExportPage,
  readDeliveryCounts,
  readFunnelEvents,
  readFunnelEventsByDay,
} = await import("../src/ads-conversion/history-readers")
const { getCtwaFunnelInput } = await import("../src/ads-conversion/schema")
const { resetHistoryReadiness } = await import(
  "../src/conversions/history-readiness"
)

const range = {
  workspaceId: "1",
  since: new Date("2026-08-10T00:00:00.000Z"),
  until: new Date("2026-08-11T23:59:59.999Z"),
}
const parse = (extra: Record<string, unknown> = {}) =>
  getCtwaFunnelInput.parse({ ...range, ...extra })

beforeEach(() => {
  vi.clearAllMocks()
  resetHistoryReadiness()
  mocks.findBackfillState.mockResolvedValue({ doneAt: new Date() })
  mocks.findByOrigin.mockResolvedValue(null)
  mocks.findWorkspaceEvent.mockResolvedValue(null)
  mocks.listPendingExportRows.mockResolvedValue([])
  mocks.countFunnelByAd.mockResolvedValue([])
  mocks.countFunnelByDayAndAd.mockResolvedValue([])
  mocks.countAdsByStatus.mockResolvedValue([])
  mocks.countConversionEventsByAd.mockResolvedValue([])
  mocks.countConversionEventsByDayAndAd.mockResolvedValue([])
  mocks.countByCapiStatus.mockResolvedValue([])
  mocks.findInboxIds.mockResolvedValue(new Map())
})

describe("readFunnelEvents", () => {
  test("maps history rows to the funnel shape and adds the still-pending rows", async () => {
    mocks.countFunnelByAd.mockResolvedValue([
      {
        adId: "ad-1",
        event: "purchase",
        channel: "whatsapp",
        count: 2,
        purchaseValue: "30",
      },
    ])
    mocks.countConversionEventsByAd.mockResolvedValue([
      { adId: "ad-1", eventType: "lead", count: 1, purchaseValue: null },
    ])

    const rows = await readFunnelEvents(parse())

    expect(rows).toEqual([
      { adId: "ad-1", eventType: "purchase", count: 2, purchaseValue: "30" },
      { adId: "ad-1", eventType: "lead", count: 1, purchaseValue: null },
    ])
    expect(mocks.countConversionEventsByAd).toHaveBeenCalledWith(
      expect.objectContaining({ onlyInFlight: true }),
      undefined,
    )
  })

  test("reports the channel of a row only for the all-channels read", async () => {
    mocks.countFunnelByAd.mockResolvedValue([
      {
        adId: "ad-1",
        event: "lead",
        channel: "messenger",
        count: 1,
        purchaseValue: null,
      },
    ])

    const rows = await readFunnelEvents(parse({ allChannels: true }))

    expect(rows).toEqual([
      {
        adId: "ad-1",
        eventType: "lead",
        count: 1,
        purchaseValue: null,
        channel: "messenger",
      },
    ])
  })

  test("defaults to WhatsApp, and drops the channel filter for allChannels", async () => {
    await readFunnelEvents(parse())
    await readFunnelEvents(parse({ allChannels: true }))
    await readFunnelEvents(parse({ channel: "instagram" }))

    expect(
      mocks.countFunnelByAd.mock.calls.map(([input]) => input.channel),
    ).toEqual(["whatsapp", undefined, "instagram"])
  })

  test("narrows a list of integrations to their destination keys, keying a gone integration by its id", async () => {
    mocks.findInboxIds.mockResolvedValue(
      new Map([
        ["10", "100"],
        ["11", null],
      ]),
    )

    await readFunnelEvents(
      parse({ channel: "messenger", integrationIds: ["10", "11"] }),
    )

    expect(mocks.findInboxIds).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        channel: "messenger",
        integrationIds: ["10", "11"],
      },
      undefined,
    )
    expect(mocks.countFunnelByAd).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "messenger",
        destinationKeys: [
          "meta:messenger:100",
          "meta:messenger:integration:11",
        ],
      }),
      undefined,
    )
  })

  test("a list overrides the single ids, like the working-table filter", async () => {
    mocks.findInboxIds.mockResolvedValue(new Map([["10", "100"]]))

    await readFunnelEvents(
      parse({
        channel: "messenger",
        integrationIds: ["10"],
        integrationMessengerId: "99",
      }),
    )

    expect(mocks.countFunnelByAd.mock.calls[0]?.[0].destinationKeys).toEqual([
      "meta:messenger:100",
    ])
  })

  test("ids of two different integrations match no event and never query history", async () => {
    const rows = await readFunnelEvents(
      parse({ integrationWhatsappId: "1", integrationMessengerId: "2" }),
    )

    expect(rows).toEqual([])
    expect(mocks.countFunnelByAd).not.toHaveBeenCalled()
    expect(mocks.countConversionEventsByAd).not.toHaveBeenCalled()
  })

  test("a list on the channel that has no integration column matches nothing", async () => {
    const rows = await readFunnelEvents(
      parse({ channel: "facebook", integrationIds: ["1"] }),
    )

    expect(rows).toEqual([])
    expect(mocks.countFunnelByAd).not.toHaveBeenCalled()
  })

  test("ignores a history event that is not an Auto send event type", async () => {
    mocks.countFunnelByAd.mockResolvedValue([
      {
        adId: "ad-1",
        event: "ViewContent",
        channel: "whatsapp",
        count: 1,
        purchaseValue: null,
      },
    ])

    await expect(readFunnelEvents(parse())).resolves.toEqual([])
  })
})

describe("readFunnelEventsByDay", () => {
  test("threads the viewer time zone and adds the pending rows", async () => {
    mocks.countFunnelByDayAndAd.mockResolvedValue([
      {
        date: "2026-08-10",
        adId: "ad-1",
        event: "lead",
        channel: "whatsapp",
        count: 2,
      },
    ])
    mocks.countConversionEventsByDayAndAd.mockResolvedValue([
      { date: "2026-08-11", adId: "ad-1", eventType: "lead", count: 1 },
    ])

    const rows = await readFunnelEventsByDay(parse({ timezone: "Asia/Saigon" }))

    expect(mocks.countFunnelByDayAndAd).toHaveBeenCalledWith(
      expect.objectContaining({ timezone: "Asia/Saigon" }),
      undefined,
    )
    expect(rows).toEqual([
      { date: "2026-08-10", adId: "ad-1", eventType: "lead", count: 2 },
      { date: "2026-08-11", adId: "ad-1", eventType: "lead", count: 1 },
    ])
  })
})

describe("readDeliveryCounts", () => {
  test("restores the raw status of skipped events, sums them and adds the pending ones", async () => {
    mocks.countAdsByStatus.mockResolvedValue([
      { status: "sent", statusReason: null, count: 4 },
      { status: "skipped", statusReason: "skipped_no_scope", count: 2 },
      { status: "skipped", statusReason: "skipped_region", count: 1 },
      { status: "failed", statusReason: null, count: 3 },
    ])
    mocks.countByCapiStatus.mockResolvedValue([
      { capiStatus: "pending", count: 5 },
    ])

    const rows = await readDeliveryCounts(parse())

    expect(rows).toEqual(
      expect.arrayContaining([
        { capiStatus: "sent", count: 4 },
        { capiStatus: "skipped_no_scope", count: 2 },
        { capiStatus: "skipped_region", count: 1 },
        { capiStatus: "failed", count: 3 },
        { capiStatus: "pending", count: 5 },
      ]),
    )
    expect(rows).toHaveLength(5)
  })

  test("ignores a skipped row whose reason is not a known status", async () => {
    mocks.countAdsByStatus.mockResolvedValue([
      { status: "skipped", statusReason: null, count: 1 },
    ])

    await expect(readDeliveryCounts(parse())).resolves.toEqual([])
  })
})

describe("readAdsExportPage", () => {
  const page = {
    workspaceId: "1",
    since: range.since,
    until: range.until,
    segment: "purchases" as const,
    limit: 10,
  }

  test("reads the purchase event, scoped to the destination of an integration id", async () => {
    mocks.findInboxIds.mockResolvedValue(new Map([["5", "50"]]))
    mocks.listAdsExportRows.mockResolvedValue({ rows: [], hasMore: false })
    mocks.findByOrigin.mockResolvedValue({
      occurredAt: new Date("2026-08-10T00:00:00Z"),
    })

    await readAdsExportPage(
      { ...page, integrationWhatsappId: "5", afterId: "77" },
      undefined,
    )

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "purchase",
        channel: undefined,
        destinationKeys: ["meta:whatsapp:50"],
        after: expect.objectContaining({ id: "ac_77" }),
        limit: 10,
      }),
      undefined,
    )
  })

  test("returns an empty last page when no event can match", async () => {
    const result = await readAdsExportPage({
      ...page,
      integrationWhatsappId: "1",
      integrationInstagramId: "2",
    })

    expect(result).toEqual({ rows: [], hasMore: false })
    expect(mocks.listAdsExportRows).not.toHaveBeenCalled()
  })
})

describe("the working table before the history backfill is done", () => {
  beforeEach(() => {
    mocks.findBackfillState.mockResolvedValue(null)
  })

  test("the funnel, daily funnel and delivery counts are the working-table reads", async () => {
    mocks.countConversionEventsByAd.mockResolvedValue([
      { adId: "ad-1", eventType: "lead", count: 3, purchaseValue: null },
    ])

    await expect(readFunnelEvents(parse())).resolves.toEqual([
      { adId: "ad-1", eventType: "lead", count: 3, purchaseValue: null },
    ])
    await readFunnelEventsByDay(parse())
    await readDeliveryCounts(parse())

    expect(mocks.countFunnelByAd).not.toHaveBeenCalled()
    expect(mocks.countFunnelByDayAndAd).not.toHaveBeenCalled()
    expect(mocks.countAdsByStatus).not.toHaveBeenCalled()
    expect(mocks.countConversionEventsByDayAndAd).toHaveBeenCalledTimes(1)
    expect(mocks.countByCapiStatus).toHaveBeenCalledTimes(1)
  })

  test("a range older than 13 months is not rejected: the working table still holds it", async () => {
    await expect(
      readFunnelEvents(parse({ since: new Date("2020-01-01T00:00:00Z") })),
    ).resolves.toEqual([])
  })
})

describe("the 13-month window of the history", () => {
  const old = { since: new Date("2020-01-01T00:00:00Z") }

  test.each([
    ["the funnel", () => readFunnelEvents(parse(old))],
    ["the daily funnel", () => readFunnelEventsByDay(parse(old))],
    ["the delivery counts", () => readDeliveryCounts(parse(old))],
    [
      "the export",
      () =>
        readAdsExportPage({
          workspaceId: "1",
          segment: "leads",
          until: range.until,
          limit: 10,
          ...old,
        }),
    ],
  ])("%s rejects a range that starts earlier, with a 400", async (_name, read) => {
    await expect(read()).rejects.toMatchObject({
      code: "rangeTooOld",
      httpStatusCode: 400,
    })
    expect(mocks.countFunnelByAd).not.toHaveBeenCalled()
  })

  test("a range that starts inside it is read", async () => {
    await expect(
      readFunnelEvents(
        parse({ since: new Date(Date.now() - 300 * 86_400_000) }),
      ),
    ).resolves.toEqual([])
  })
})

describe("readAdsExportPage cursor and pending rows", () => {
  const page = {
    workspaceId: "1",
    since: range.since,
    until: range.until,
    segment: "leads" as const,
    limit: 2,
  }
  const row = (id: string, occurredAt: string) => ({
    id,
    contactId: "c",
    contactName: null,
    phoneNumber: null,
    email: null,
    adId: "ad-1",
    occurredAt: new Date(occurredAt),
    channel: "messenger",
  })

  test("merges the pending rows into the page by event time, and reports a further page", async () => {
    mocks.listAdsExportRows.mockResolvedValue({
      rows: [
        row("10", "2026-08-10T10:00:00Z"),
        row("30", "2026-08-10T12:00:00Z"),
      ],
      hasMore: false,
    })
    mocks.listPendingExportRows.mockResolvedValue([
      row("20", "2026-08-10T11:00:00Z"),
    ])

    const result = await readAdsExportPage(page)

    expect(result.rows.map((item) => item.id)).toEqual(["10", "20"])
    expect(result.rows[0]).not.toHaveProperty("channel")
    expect(result.hasMore).toBe(true)
  })

  test("a cursor that is still pending resumes from its working row", async () => {
    mocks.findByOrigin.mockResolvedValue(null)
    mocks.findWorkspaceEvent.mockResolvedValue({
      occurredAt: new Date("2026-08-10T11:00:00Z"),
    })
    mocks.listAdsExportRows.mockResolvedValue({ rows: [], hasMore: false })

    await readAdsExportPage({ ...page, afterId: "20" })

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        after: { occurredAt: new Date("2026-08-10T11:00:00Z"), id: "ac_20" },
      }),
      undefined,
    )
  })

  test("a cursor found nowhere is a 400 invalidCursor", async () => {
    await expect(
      readAdsExportPage({ ...page, afterId: "999" }),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 400 })
  })
})

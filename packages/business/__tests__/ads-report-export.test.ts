import { beforeEach, describe, expect, test, vi } from "vitest"
import type {
  AttributedAdsNetworkCapabilities,
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "../src/ads-attribution/attributed-ads-schema"
import type {
  AdsTimeReport,
  AdsTimeReportMetrics,
} from "../src/ads-attribution/time-report-schema"

const ENDS_WITH_1000 = /"1000"$/

const mocks = vi.hoisted(() => ({
  buildAdsAttributedAds: vi.fn(),
  getAdsTimeReport: vi.fn(),
  record: vi.fn(),
}))

vi.mock("../src/ads-attribution/attributed-ads", () => ({
  buildAdsAttributedAds: mocks.buildAdsAttributedAds,
}))
vi.mock("../src/ads-attribution/time-report", () => ({
  getAdsTimeReport: mocks.getAdsTimeReport,
}))
vi.mock("../src/audit/service", () => ({
  auditService: { record: mocks.record },
}))

const { exportAdsReport } = await import("../src/ads-export/service")
const {
  adsReportExportInputSchema,
  adsReportExportQuerySchema,
  MAX_ADS_EXPORT_BYTES,
} = await import("../src/ads-export/export-schema")
const { rowColumnValue } = await import("../src/ads-export/column-values")

type NetworkData = NonNullable<AttributedAdsRow["networkData"]>
type Built = Omit<
  ReadyAdsAttributedAds,
  "page" | "perPage" | "totalCount" | "pageCount"
>

const BOM = "\uFEFF"
const RANGE = {
  from: "2026-12-09T17:00:00.000Z",
  to: "2026-12-12T17:00:00.000Z",
}

const networkData = (patch: Partial<NetworkData> = {}): NetworkData => ({
  currency: "USD",
  spend: 12.5,
  impressions: 1000,
  reach: 800,
  frequency: 1.25,
  clicks: 25,
  ctr: 2.5,
  cpc: 0.5,
  cpm: 12.5,
  linkClicks: 20,
  linkCtr: 2,
  linkCpc: 0.625,
  messagingConversationsStarted: 6,
  newMessagingConversations: 5,
  leads: 3,
  purchases: 2,
  purchaseValue: 40,
  purchaseRoas: 3.2,
  comments: 7,
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  budget: null,
  status: "active",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  reviewFeedback: [],
  ...patch,
})

const totalsEntry = (currency: string, spend: number) => {
  const {
    reach: _reach,
    frequency: _frequency,
    budget: _budget,
    status: _status,
    configuredStatus: _configured,
    effectiveStatus: _effective,
    reviewFeedback: _review,
    ...entry
  } = networkData({ currency, spend })
  return entry
}

const row = (patch: Partial<AttributedAdsRow> = {}): AttributedAdsRow => ({
  key: "meta:111",
  network: "meta",
  adKey: "111",
  campaignId: "c1",
  name: "Summer sale",
  campaignName: "Summer",
  adSetId: "s1",
  adSetName: "Women 25-34",
  adAccountId: "act_9",
  unnamedAd: null,
  entityStatus: {
    status: "active",
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
  },
  conversations: 4,
  phones: 3,
  newOrders: 2,
  closedOrders: 1,
  unknownOrders: 0,
  closeRate: 0.5,
  revenueByCurrency: [{ amount: "500000", currency: "VND" }],
  networkData: networkData(),
  ...patch,
})

const column = (totals: "sameCurrency" | "singleNetwork" | "none") => ({
  levels: ["campaign", "adSet", "ad"] as const,
  aggregation: totals === "none" ? ("none" as const) : ("sum" as const),
  totals,
})
const CAPABILITIES: AttributedAdsNetworkCapabilities[] = [
  {
    network: "meta",
    levels: ["campaign", "adSet", "ad"],
    columns: {
      spend: column("sameCurrency"),
      impressions: column("sameCurrency"),
      reach: column("none"),
      linkClicks: column("singleNetwork"),
      budget: column("none"),
    },
    actions: {},
  },
]

const built = (patch: Partial<Built> = {}): Built => ({
  state: "ready",
  level: "ad",
  timezone: "Asia/Ho_Chi_Minh",
  requestedRange: RANGE,
  effectiveRange: RANGE,
  expandedToWholeDays: false,
  attributionVersion: "last_touch_7d_v1",
  phoneCountMode: "perAdClick",
  dataAsOf: "2026-12-24T00:00:00.000Z",
  provisionalSince: "2026-12-21T00:00:00.000Z",
  coverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: RANGE.from,
  },
  orderCoverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: RANGE.from,
  },
  statusCounts: { on: 1, off: 0, deleted: 0, unknown: 1 },
  rows: [
    row(),
    // A click without an ad id on a network that is not connected.
    row({
      key: "google:~",
      network: "google",
      adKey: null,
      campaignId: null,
      name: null,
      campaignName: null,
      adSetId: null,
      adSetName: null,
      adAccountId: null,
      networkData: null,
      phones: 3,
      revenueByCurrency: [],
    }),
  ],
  totals: {
    conversations: 8,
    // Distinct over both rows: one contact clicked both ads.
    phones: 5,
    newOrders: 4,
    closedOrders: 2,
    unknownOrders: 0,
    closeRate: 0.5,
    revenueByCurrency: [{ amount: "500000", currency: "VND" }],
    networkByCurrency: [totalsEntry("USD", 12.5)],
  },
  networkCoverage: [
    {
      network: "meta",
      state: "connected",
      dataLevel: "ad",
      metricBasis: "native",
      timezone: "Asia/Ho_Chi_Minh",
      dataAsOf: "2026-12-24T00:00:00.000Z",
      isStale: false,
    },
    {
      network: "google",
      state: "notConnected",
      dataLevel: null,
      metricBasis: null,
      timezone: null,
      dataAsOf: null,
      isStale: false,
    },
  ],
  networkCapabilities: CAPABILITIES,
  ...patch,
})

const ATTRIBUTED = {
  workspaceId: "1",
  tab: "attributed" as const,
  from: "2026-12-10T00:00:00+07:00",
  to: "2026-12-13T00:00:00+07:00",
  columns: ["closed", "phone", "rev", "spend", "reach", "click"],
}

/** The table part of a file: its lines up to the empty line before the notes, without the BOM. */
const tableOf = (csv: string): string[] =>
  csv.slice(BOM.length).split("\n\n")[0]?.split("\n") ?? []
const notesOf = (csv: string): string[] =>
  csv.split("\n\n")[1]?.trimEnd().split("\n") ?? []

const ready = async (input: Record<string, unknown>) => {
  const file = await exportAdsReport(
    input as Parameters<typeof exportAdsReport>[0],
  )
  if (file.state !== "ready") {
    throw new Error(`expected a file, got ${file.reason}`)
  }
  return file
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.buildAdsAttributedAds.mockResolvedValue(built())
})

describe("exportAdsReport — Ads tab", () => {
  test("writes the header, every row in the report's order, the totals and the notes", async () => {
    const file = await ready(ATTRIBUTED)

    expect(file.csv.startsWith(BOM)).toBe(true)
    expect(tableOf(file.csv)).toEqual([
      '"rowType","network","adAccountId","campaignId","campaignName","adSetId","adSetName","adKey","name","currency","closedOrders","phones","revenue.VND","spend","reach","clicks"',
      '"row","meta","act_9","c1","Summer","s1","Women 25-34","111","Summer sale","USD","1","3","500000","12.5","800","20"',
      // Google is not connected: its network cells are empty, never 0; our numbers stay.
      '"row","google","","","","","","","","","1","3","0","","",""',
      // Phones is the report's distinct total (5), not the rows' sum (6); reach has no total.
      '"total","","","","","","","","","USD","2","5","500000","12.5","",""',
    ])
    expect(file.rowCount).toBe(2)
    expect(file.fileName).toBe("ads-attributed-ad-2026-12-10-2026-12-12.csv")
    expect(file.mimeType).toBe("text/csv;charset=utf-8")
    expect(notesOf(file.csv)).toEqual(
      expect.arrayContaining([
        '"report","attributed"',
        '"from","2026-12-10T00:00:00+07:00"',
        '"to","2026-12-13T00:00:00+07:00"',
        '"timezone","Asia/Ho_Chi_Minh"',
        '"sort","closedOrders desc"',
        '"network.google","notConnected"',
      ]),
    )
  })

  test("a failed report build (its ownership write failed) fails the export: no file, no audit entry", async () => {
    mocks.buildAdsAttributedAds.mockRejectedValue(new Error("db down"))

    await expect(ready(ATTRIBUTED)).rejects.toThrow("db down")
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("builds the report once with the tab's input, never page by page", async () => {
    await ready({
      ...ATTRIBUTED,
      level: "campaign",
      network: "meta",
      search: "sale",
      sortBy: "spend",
      sortDirection: "asc",
      sortCurrency: "USD",
      page: 3,
      perPage: 10,
    })

    expect(mocks.buildAdsAttributedAds).toHaveBeenCalledOnce()
    const [input] = mocks.buildAdsAttributedAds.mock.calls[0] ?? []
    expect(input).toMatchObject({
      workspaceId: "1",
      level: "campaign",
      network: "meta",
      search: "sale",
      sortBy: "spend",
      sortDirection: "asc",
      sortCurrency: "USD",
    })
    expect(input).not.toHaveProperty("page")
    expect(input).not.toHaveProperty("perPage")
  })

  test.each([
    ["campaign", '"rowType","network","adAccountId","campaignId","name"'],
    [
      "adSet",
      '"rowType","network","adAccountId","campaignId","campaignName","adSetId","name"',
    ],
  ] as const)("names the rows of a %s report by that level", async (level, identity) => {
    mocks.buildAdsAttributedAds.mockResolvedValue(built({ level }))

    const file = await ready({ ...ATTRIBUTED, level, columns: ["conv"] })

    expect(tableOf(file.csv)[0]).toBe(`${identity},"conversations"`)
    expect(file.fileName).toBe(
      `ads-attributed-${level}-2026-12-10-2026-12-12.csv`,
    )
  })

  test("never adds currencies: revenue per currency, the network's money one row per currency, counts added up", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        rows: [
          row({
            revenueByCurrency: [
              { amount: "500000", currency: "VND" },
              { amount: "20", currency: "USD" },
            ],
          }),
          row({
            key: "meta:222",
            adKey: "222",
            networkData: networkData({ currency: "EUR", spend: 7 }),
            revenueByCurrency: [],
          }),
        ],
        totals: {
          ...built().totals,
          revenueByCurrency: [
            { amount: "20", currency: "USD" },
            { amount: "500000", currency: "VND" },
          ],
          networkByCurrency: [totalsEntry("EUR", 7), totalsEntry("USD", 12.5)],
        },
      }),
    )

    const file = await ready({
      ...ATTRIBUTED,
      columns: ["rev", "spend", "impr"],
    })

    const lines = tableOf(file.csv)
    expect(lines[0]).toBe(
      '"rowType","network","adAccountId","campaignId","campaignName","adSetId","adSetName","adKey","name","currency","revenue.USD","revenue.VND","spend","impressions"',
    )
    expect(lines.slice(3)).toEqual([
      '"total","","","","","","","","","","20","500000","","2000"',
      '"currencyTotal","","","","","","","","","EUR","","","7",""',
      '"currencyTotal","","","","","","","","","USD","","","12.5",""',
    ])
  })

  test("a count adds up over the accounts that have it, whatever their currency", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        totals: {
          ...built().totals,
          networkByCurrency: [
            { ...totalsEntry("EUR", 7), impressions: null },
            totalsEntry("USD", 12.5),
          ],
        },
      }),
    )

    const file = await ready({ ...ATTRIBUTED, columns: ["impr"] })

    expect(
      tableOf(file.csv).find((line) => line.startsWith('"total"')),
    ).toMatch(ENDS_WITH_1000)
  })

  test("a total no row has a value for stays empty, never 0 (typed-in tracking-link cost only)", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        totals: {
          ...built().totals,
          networkByCurrency: [
            { ...totalsEntry("USD", 12.5), impressions: null, cpm: null },
          ],
        },
      }),
    )

    const file = await ready({ ...ATTRIBUTED, columns: ["spend", "impr"] })

    expect(tableOf(file.csv).at(-1)).toBe(
      '"total","","","","","","","","","USD","12.5",""',
    )
  })

  test("a range before counting started leaves our numbers empty, never 0", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        orderCoverage: {
          countedSince: "2026-12-11T00:00:00.000Z",
          complete: false,
          countedFrom: null,
        },
        rows: [
          row({
            newOrders: null,
            closedOrders: null,
            unknownOrders: null,
            closeRate: null,
            revenueByCurrency: null,
          }),
        ],
        totals: {
          ...built().totals,
          newOrders: null,
          closedOrders: null,
          unknownOrders: null,
          closeRate: null,
          revenueByCurrency: null,
        },
      }),
    )

    const file = await ready({
      ...ATTRIBUTED,
      columns: ["closed", "rate", "rev", "cpo"],
    })

    expect(tableOf(file.csv).slice(1)).toEqual([
      '"row","meta","act_9","c1","Summer","s1","Women 25-34","111","Summer sale","USD","","","",""',
      '"total","","","","","","","","","USD","","","",""',
    ])
  })

  test("a row with a state but no network numbers leaves them empty, never 0 (spend, cost per order, totals)", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        rows: [
          row({
            networkData: null,
            entityStatus: {
              status: "paused",
              configuredStatus: "PAUSED",
              effectiveStatus: "PAUSED",
            },
          }),
        ],
        totals: { ...built().totals, networkByCurrency: [] },
      }),
    )

    const file = await ready({
      ...ATTRIBUTED,
      columns: ["spend", "cpo", "closed"],
    })

    expect(tableOf(file.csv).slice(1)).toEqual([
      '"row","meta","act_9","c1","Summer","s1","Women 25-34","111","Summer sale","","","","1"',
      '"total","","","","","","","","","","","","2"',
    ])
  })

  test("a partly counted range writes each family's counted start; the status filter is a note", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        coverage: {
          countedSince: "2026-12-11T06:00:00.000Z",
          complete: false,
          countedFrom: "2026-12-11T06:00:00.000Z",
        },
        orderCoverage: {
          countedSince: "2026-12-12T00:00:00.000Z",
          complete: false,
          countedFrom: "2026-12-12T00:00:00.000Z",
        },
      }),
    )

    const file = await ready({ ...ATTRIBUTED, status: "off" })

    expect(notesOf(file.csv)).toEqual(
      expect.arrayContaining([
        '"conversationsCountedFrom","2026-12-11T06:00:00.000Z"',
        '"ordersCountedFrom","2026-12-12T00:00:00.000Z"',
        '"status","off"',
      ]),
    )
  })

  test("the status filter reaches the report build", async () => {
    await ready({ ...ATTRIBUTED, status: "allButDeleted" })

    expect(mocks.buildAdsAttributedAds.mock.calls[0]?.[0]).toMatchObject({
      status: "allButDeleted",
    })
    await ready(ATTRIBUTED)
    expect(
      mocks.buildAdsAttributedAds.mock.calls[1]?.[0].status,
    ).toBeUndefined()
  })

  test("the creative filter of the Ads tab reaches the report build (the file holds that creative's ads and totals only) and is a note", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({ rows: [row({ creativeId: "cr_1", creativeName: "Banner" })] }),
    )

    const file = await ready({ ...ATTRIBUTED, creativeId: "cr_1" })

    expect(mocks.buildAdsAttributedAds.mock.calls[0]?.[0]).toMatchObject({
      creativeId: "cr_1",
    })
    expect(file.rowCount).toBe(1)
    expect(notesOf(file.csv)).toEqual(
      expect.arrayContaining(['"creativeId","cr_1"']),
    )
    await ready(ATTRIBUTED)
    expect(
      mocks.buildAdsAttributedAds.mock.calls[1]?.[0].creativeId,
    ).toBeUndefined()
  })

  test("neutralizes formulas and quotes every cell, names and ids included", async () => {
    const names = [
      '=HYPERLINK("http://x","y")',
      "+1+1",
      "-2+3",
      "@SUM(A1)",
      "\t=1",
      "\r=1",
      " =1",
      "Line\n=1",
      'Quote "here"',
    ]
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        rows: names.map((name, index) =>
          row({ key: `meta:${index}`, adKey: `=${index}`, name }),
        ),
      }),
    )

    const file = await ready({ ...ATTRIBUTED, columns: ["conv"] })

    const guarded = [
      `'=HYPERLINK(""http://x"",""y"")`,
      "'+1+1",
      "'-2+3",
      "'@SUM(A1)",
      "'\t=1",
      // A carriage return alone is not a line break: it is guarded, not flattened.
      "'\r=1",
      // A leading space is not a formula for a spreadsheet; a line break becomes a space.
      " =1",
      "Line =1",
      'Quote ""here""',
    ]
    expect(tableOf(file.csv).slice(1, -1)).toEqual(
      guarded.map(
        (name, index) =>
          `"row","meta","act_9","c1","Summer","s1","Women 25-34","'=${index}","${name}","4"`,
      ),
    )
  })

  test("writes negative numbers and amounts as numbers, while a name that looks like one stays guarded", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        rows: [
          row({
            name: "-1+1",
            adKey: "=SUM()",
            networkData: networkData({ spend: -3.5 }),
            revenueByCurrency: [{ amount: "-20.5", currency: "VND" }],
          }),
        ],
      }),
    )

    const file = await ready({ ...ATTRIBUTED, columns: ["rev", "spend"] })

    expect(tableOf(file.csv)[1]).toBe(
      `"row","meta","act_9","c1","Summer","s1","Women 25-34","'=SUM()","'-1+1","USD","-20.5","-3.5"`,
    )
  })

  test("over a limit: no file, nothing audited", async () => {
    mocks.buildAdsAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await expect(exportAdsReport(ATTRIBUTED)).resolves.toEqual({
      state: "tooLarge",
      reason: "tooManyRows",
    })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("a file over 8 MiB is refused whole, never cut", async () => {
    const name = "x".repeat(1024 * 1024)
    mocks.buildAdsAttributedAds.mockResolvedValue(
      built({
        rows: Array.from({ length: 9 }, (_, index) =>
          row({ key: `meta:${index}`, name }),
        ),
      }),
    )

    await expect(exportAdsReport(ATTRIBUTED)).resolves.toEqual({
      state: "tooLarge",
      reason: "fileTooLarge",
    })
    expect(MAX_ADS_EXPORT_BYTES).toBe(8 * 1024 * 1024)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("records the export without the file's contents", async () => {
    await exportAdsReport(ATTRIBUTED, { userId: "u1" })

    expect(mocks.record).toHaveBeenCalledOnce()
    const [entry] = mocks.record.mock.calls[0] ?? []
    expect(entry).toMatchObject({
      action: "export",
      workspaceId: "1",
      userId: "u1",
    })
    expect(entry.detail).toContain("2 rows")
    expect(entry.detail).not.toContain("Summer")
  })
})

const NOT_COUNTED: AdsTimeReportMetrics = {
  conversationsFromAds: null,
  organicConversations: null,
  allConversations: null,
  phonesFromAds: null,
  coverage: { countedSince: "2026-12-02T00:00:00.000Z", complete: false },
  newOrders: null,
  closedOrders: null,
  unknownOrders: null,
  closeRate: null,
  revenueByCurrency: null,
  ordersByNetwork: null,
  orderCoverage: { countedSince: "2026-12-02T00:00:00.000Z", complete: false },
}
const COUNTED: AdsTimeReportMetrics = {
  conversationsFromAds: [
    { network: "meta", count: 12 },
    { network: null, count: 1 },
  ],
  organicConversations: 30,
  allConversations: 43,
  phonesFromAds: 5,
  coverage: { countedSince: "2026-12-02T00:00:00.000Z", complete: true },
  newOrders: 10,
  closedOrders: 6,
  unknownOrders: 2,
  closeRate: 0.75,
  revenueByCurrency: [{ currency: "VND", amount: "5400000" }],
  ordersByNetwork: [],
  orderCoverage: { countedSince: "2026-12-02T00:00:00.000Z", complete: true },
}
const TIME_REPORT: AdsTimeReport = {
  timezone: "Asia/Ho_Chi_Minh",
  phoneCountMode: "perContact",
  countedSince: "2026-12-02T00:00:00.000Z",
  provisionalSince: "2026-12-05T10:00:00.000Z",
  buckets: [
    {
      start: "2026-11-30T17:00:00.000Z",
      end: "2026-12-01T17:00:00.000Z",
      ...NOT_COUNTED,
    },
    {
      start: "2026-12-01T17:00:00.000Z",
      end: "2026-12-02T17:00:00.000Z",
      ...COUNTED,
    },
  ],
  // Distinct phones over the range: not the sum of the buckets.
  totals: { ...NOT_COUNTED, phonesFromAds: 4 },
}
const TIME = {
  workspaceId: "1",
  tab: "time" as const,
  from: "2026-12-01T00:00:00+07:00",
  to: "2026-12-03T00:00:00+07:00",
  bucket: "day" as const,
  network: "meta" as const,
  columns: [
    "adConversations",
    "conversations.meta",
    "conversations.other",
    "phones",
    "closeRate",
    "revenue",
  ],
}

describe("exportAdsReport — Time tab", () => {
  test("one row per bucket newest first as on the page, in local time, then the totals", async () => {
    mocks.getAdsTimeReport.mockResolvedValue(TIME_REPORT)

    const file = await ready(TIME)

    expect(mocks.getAdsTimeReport).toHaveBeenCalledWith({
      workspaceId: "1",
      from: TIME.from,
      to: TIME.to,
      bucket: "day",
      network: "meta",
      channel: undefined,
      inboxIds: undefined,
      phoneCountMode: undefined,
    })
    expect(tableOf(file.csv)).toEqual([
      '"rowType","start","end","adConversations","conversations.meta","conversations.other","phones","closeRate","revenue.VND"',
      '"row","2026-12-02T00:00:00+07:00","2026-12-03T00:00:00+07:00","13","12","1","5","0.75","5400000"',
      '"row","2026-12-01T00:00:00+07:00","2026-12-02T00:00:00+07:00","","","","","",""',
      '"total","","","","","","4","",""',
    ])
    expect(file.rowCount).toBe(2)
    expect(file.fileName).toBe("ads-time-2026-12-01-2026-12-02.csv")
    expect(notesOf(file.csv)).toEqual(
      expect.arrayContaining(['"bucket","day"', '"network","meta"']),
    )
  })
})

describe("adsReportExportInputSchema", () => {
  const issuesOf = (input: Record<string, unknown>) =>
    adsReportExportInputSchema
      .safeParse(input)
      .error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)

  test("accepts each tab's own input", () => {
    expect(issuesOf(ATTRIBUTED)).toBeUndefined()
    expect(issuesOf(TIME)).toBeUndefined()
    expect(
      adsReportExportInputSchema.parse({ ...TIME, columns: "phones,revenue" })
        .columns,
    ).toEqual(["phones", "revenue"])
  })

  test("refuses unknown and repeated columns of the tab", () => {
    expect(
      issuesOf({ ...ATTRIBUTED, columns: ["closed", "phones", "closed"] }),
    ).toEqual([
      'columns.1: Unknown column "phones" for tab attributed',
      'columns.2: Column "closed" is listed twice',
    ])
    expect(issuesOf({ ...TIME, columns: ["closed"] })).toEqual([
      'columns.0: Unknown column "closed" for tab time',
    ])
  })

  test("keeps each tab's rules: bucket for time only, the Ads fields for attributed only", () => {
    const { bucket: _bucket, ...noBucket } = TIME
    expect(issuesOf(noBucket)).toEqual([
      "bucket: bucket is required for tab time",
    ])
    expect(issuesOf({ ...TIME, level: "ad" })).toEqual([
      "level: level is only for tab attributed",
    ])
    expect(issuesOf({ ...ATTRIBUTED, bucket: "day" })).toEqual([
      "bucket: bucket is only for tab time",
    ])
  })

  test("the creative filter is an Ads tab field", () => {
    expect(issuesOf({ ...ATTRIBUTED, creativeId: "cr_1" })).toBeUndefined()
    expect(issuesOf({ ...TIME, creativeId: "cr_1" })).toEqual([
      "creativeId: creativeId is only for tab attributed",
    ])
  })

  test("status is an Ads tab field with the report's choices", () => {
    expect(issuesOf({ ...ATTRIBUTED, status: "deleted" })).toBeUndefined()
    expect(issuesOf({ ...ATTRIBUTED, status: "nope" })).toEqual([
      expect.stringContaining("status:"),
    ])
    expect(issuesOf({ ...TIME, status: "on" })).toEqual([
      "status: status is only for tab attributed",
    ])
  })

  test("the channel and inbox descriptions name both tabs", () => {
    const { shape } = adsReportExportQuerySchema
    expect(shape.inboxIds.description).toContain("Facebook Page")
    expect(shape.inboxIds.description).toContain("`tab: time`")
    expect(shape.channel.description).toContain("`tab: attributed`")
  })

  test("keeps the reports' limits: 366 days, 31 days of hours, an amount sort needs its currency", () => {
    expect(
      issuesOf({ ...ATTRIBUTED, to: "2027-12-20T00:00:00+07:00" }),
    ).toEqual([expect.stringContaining("to: The range is at most 366 days")])
    expect(
      issuesOf({ ...TIME, bucket: "hour", to: "2027-01-05T00:00:00+07:00" }),
    ).toEqual([expect.stringContaining("bucket: Hour buckets need")])
    expect(issuesOf({ ...ATTRIBUTED, sortBy: "spend" })).toEqual([
      "sortCurrency: sortCurrency is required to sort by spend",
    ])
  })
})

describe("the close rate of a partly counted range", () => {
  const closeRateOf = (
    orderCountedFrom: string | null,
  ): ReturnType<typeof rowColumnValue> =>
    rowColumnValue(
      "rate",
      row({ newOrders: 0, closedOrders: 0, closeRate: null }),
      {
        report: {
          ...built({
            orderCoverage: {
              countedSince: "2026-12-11T00:00:00.000Z",
              complete: false,
              countedFrom: orderCountedFrom,
            },
          }),
          page: 1,
          perPage: 1,
          totalCount: 0,
          pageCount: 0,
        },
        network: null,
      },
    )

  test("a zero denominator with some of the range counted is no data, not 'not counted'", () => {
    expect(closeRateOf("2026-12-12T00:00:00.000Z")).toEqual({ kind: "none" })
  })

  test("nothing counted is 'not counted'", () => {
    expect(closeRateOf(null)).toEqual({
      kind: "missing",
      missing: { reason: "notCounted", coverage: "orders" },
    })
  })
})

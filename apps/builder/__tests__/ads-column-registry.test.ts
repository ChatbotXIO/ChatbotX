import type { useTranslations } from "next-intl"
import { describe, expect, test } from "vitest"
import {
  drillTargetOf,
  formatAttributedRowName,
} from "@/features/ads/lib/ads-attributed-report"
import {
  type CellContext,
  rowCell,
  totalCell,
} from "@/features/ads/lib/ads-column-cells"
import {
  columnsFor,
  DEFAULT_COLUMNS,
  DEFAULT_OVERVIEW_CARDS,
  resolveColumns,
  resolveOverviewCards,
  sortKeyOf,
} from "@/features/ads/lib/ads-columns"
import { levelNounKey } from "@/features/ads/lib/ads-level-noun"
import {
  attributedReport,
  attributedRow,
  networkData,
  networkEntry,
} from "./helpers/ads-attributed-fixtures"

// Keys with their values, so a test reads what a message got.
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as ReturnType<
  typeof useTranslations
>

const context = (
  patch: Partial<CellContext["report"]> = {},
  network: CellContext["network"] = null,
): CellContext => ({
  report: attributedReport(patch),
  network,
  t,
  locale: "en",
})

type NetworkData = NonNullable<ReturnType<typeof attributedRow>["networkData"]>

const text = (value: ReturnType<typeof rowCell>) =>
  value.kind === "text" ? value.text : value
const reason = (value: ReturnType<typeof rowCell>) =>
  value.kind === "missing" ? value.reason : value

describe("saved views", () => {
  test("unknown and repeated column ids are dropped; none left is the default", () => {
    expect(
      resolveColumns({
        version: 1,
        visible: ["conv", "gone", "spend", "conv"],
      }),
    ).toEqual(["conv", "spend"])
    expect(resolveColumns({ version: 1, visible: ["gone"] })).toEqual(
      DEFAULT_COLUMNS,
    )
    expect(resolveColumns(null)).toEqual(DEFAULT_COLUMNS)
  })

  test("cards: unknown ids are dropped; none left (or none saved) is the default", () => {
    expect(resolveOverviewCards(null)).toEqual(DEFAULT_OVERVIEW_CARDS)
    expect(resolveOverviewCards({ version: 1, visible: ["gone"] })).toEqual(
      DEFAULT_OVERVIEW_CARDS,
    )
    expect(
      resolveOverviewCards({ version: 1, visible: ["rev", "click", "gone"] }),
    ).toEqual(["rev"])
  })
})

describe("sorting", () => {
  test("a click column sorts by the field it shows, so only with one network picked", () => {
    expect(sortKeyOf("click", null)).toBeNull()
    expect(sortKeyOf("click", "meta")).toBe("linkClicks")
    expect(sortKeyOf("cpc", "google")).toBe("cpc")
    expect(sortKeyOf("spend", null)).toBe("spend")
    expect(sortKeyOf("closed", null)).toBe("closedOrders")
  })

  test("budget and our ratios over spend have no sort", () => {
    expect(sortKeyOf("bud", "meta")).toBeNull()
    expect(sortKeyOf("cpo", "meta")).toBeNull()
  })
})

describe("row cells", () => {
  test("Meta click columns show link clicks; Google's show its clicks", () => {
    const meta = attributedRow()
    const google = attributedRow({
      key: "google:c9",
      network: "google",
      adKey: null,
      networkData: networkData({ clicks: 9, linkClicks: null, ctr: 1.5 }),
    })
    const campaigns = context({
      level: "campaign",
      networkCoverage: [
        ...attributedReport().networkCoverage.slice(0, 1),
        {
          network: "google",
          state: "connected",
          dataLevel: "campaign",
          metricBasis: "native",
          timezone: null,
          dataAsOf: null,
          isStale: false,
        },
      ],
    })

    expect(text(rowCell("click", meta, campaigns))).toBe("20")
    expect(text(rowCell("ctr", meta, campaigns))).toBe("2%")
    expect(text(rowCell("click", google, campaigns))).toBe("9")
    expect(text(rowCell("ctr", google, campaigns))).toBe("1.5%")
  })

  test("a column a network lacks at this level is a dash with the reason, never 0", () => {
    const googleAd = attributedRow({
      key: "google:1~2",
      network: "google",
      adKey: "1~2",
      networkData: null,
    })
    const connected = context({
      networkCoverage: [
        {
          network: "google",
          state: "connected",
          dataLevel: "campaign",
          metricBasis: null,
          timezone: null,
          dataAsOf: null,
          isStale: false,
        },
      ],
    })

    expect(reason(rowCell("reach", googleAd, connected))).toBe(
      'ads.attributed.missing.unsupportedHere {"network":"Google","levels":"ads.attributed.levels.campaign"}',
    )
    expect(reason(rowCell("cmt", googleAd, connected))).toBe(
      'ads.attributed.missing.unsupported {"network":"Google"}',
    )
  })

  test("a network we do not read yet says so", () => {
    const tiktok = attributedRow({
      key: "tiktok:5",
      network: "tiktok",
      networkData: null,
    })
    const report = context({
      networkCoverage: [
        {
          network: "tiktok",
          state: "unavailable",
          reason: "notSupported",
          dataLevel: null,
          metricBasis: null,
          timezone: null,
          dataAsOf: null,
          isStale: false,
        },
      ],
    })

    expect(reason(rowCell("spend", tiktok, report))).toBe(
      'ads.attributed.missing.notReadYet {"network":"TikTok"}',
    )
  })

  test("a parent row summed from its ads under an inbox filter has no reach, with the basis note", () => {
    const campaign = attributedRow({
      key: "meta:c1",
      adKey: null,
      networkData: networkData({ reach: null, frequency: null }),
    })
    const summed = context({
      level: "campaign",
      networkCoverage: [
        {
          network: "meta",
          state: "connected",
          dataLevel: "ad",
          metricBasis: "summedAds",
          timezone: null,
          dataAsOf: null,
          isStale: false,
        },
      ],
    })

    expect(reason(rowCell("reach", campaign, summed))).toBe(
      "ads.attributed.missing.summedAds",
    )
    expect(reason(rowCell("freq", campaign, summed))).toBe(
      "ads.attributed.missing.summedAds",
    )
    expect(text(rowCell("spend", campaign, summed))).toBe("$12.50")
  })

  test("an ad shows its campaign's budget and says where it is set", () => {
    const budget = {
      ownerLevel: "campaign" as const,
      ownerId: "c1",
      period: "daily" as const,
      amount: 50,
      remaining: null,
      currency: "USD",
      sharedCampaignCount: null,
    }
    const ad = attributedRow({ networkData: networkData({ budget }) })

    expect(rowCell("bud", ad, context())).toEqual({
      kind: "text",
      text: "$50.00",
      notes: [
        "ads.attributed.budget.daily",
        "ads.attributed.budget.of.campaign",
      ],
    })
    expect(rowCell("bud", ad, context({ level: "campaign" }))).toEqual({
      kind: "text",
      text: "$50.00",
      notes: ["ads.attributed.budget.daily"],
    })
    expect(rowCell("left", ad, context())).toEqual({ kind: "dash" })
  })

  test("cost per closed order and revenue / spend use the row's spend in its currency", () => {
    const vndAd = attributedRow({
      closedOrders: 2,
      revenueByCurrency: [{ amount: "1000000", currency: "VND" }],
      networkData: networkData({ currency: "VND", spend: 200_000 }),
    })

    expect(text(rowCell("cpo", vndAd, context()))).toBe("₫100,000")
    expect(text(rowCell("rs", vndAd, context()))).toBe("5")
    // USD spend, VND revenue: never divided.
    expect(reason(rowCell("rs", attributedRow(), context()))).toBe(
      "ads.attributed.missing.otherCurrency",
    )
  })
})

describe("totals", () => {
  test("reach and budget have no total; clicks only with one network, then the network's field", () => {
    expect(reason(totalCell("reach", context()))).toBe(
      "ads.attributed.missing.noTotalReach",
    )
    expect(reason(totalCell("bud", context()))).toBe(
      "ads.attributed.missing.noTotal",
    )
    expect(reason(totalCell("click", context()))).toBe(
      "ads.attributed.missing.acrossNetworks",
    )
    expect(totalCell("click", context({}, "meta"))).toEqual({
      kind: "lines",
      lines: ["20"],
    })
    expect(totalCell("spend", context())).toEqual({
      kind: "lines",
      lines: ["$12.50"],
    })
  })

  test("spend in two currencies: one line each, and no cost per order", () => {
    const twoCurrencies = context({
      totals: {
        ...attributedReport().totals,
        networkByCurrency: [
          networkEntry(),
          networkEntry({ currency: "EUR", spend: 3 }),
        ],
      },
    })

    expect(totalCell("spend", twoCurrencies)).toEqual({
      kind: "lines",
      lines: ["$12.50", "€3.00"],
    })
    expect(reason(totalCell("cpo", twoCurrencies))).toBe(
      "ads.attributed.missing.severalCurrencies",
    )
  })

  test("revenue / spend totals: revenue only in another currency is no ratio, never 0", () => {
    // USD spend, VND revenue.
    expect(reason(totalCell("rs", context()))).toBe(
      "ads.attributed.missing.otherCurrency",
    )
    const sameCurrency = context({
      totals: {
        ...attributedReport().totals,
        revenueByCurrency: [{ amount: "25", currency: "USD" }],
      },
    })
    expect(totalCell("rs", sameCurrency)).toEqual({
      kind: "lines",
      lines: ["2"],
    })
    const noRevenue = context({
      totals: { ...attributedReport().totals, revenueByCurrency: [] },
    })
    expect(totalCell("rs", noRevenue)).toEqual({ kind: "lines", lines: ["0"] })
  })
})

describe("Google", () => {
  const googleCoverage = (
    patch: Partial<CellContext["report"]["networkCoverage"][number]> = {},
  ): CellContext["report"]["networkCoverage"][number] => ({
    network: "google",
    state: "connected",
    dataLevel: "campaign",
    metricBasis: "native",
    timezone: null,
    dataAsOf: null,
    isStale: false,
    ...patch,
  })
  const googleCampaign = (patch: Partial<NetworkData> = {}) =>
    attributedRow({
      key: "google:g1",
      network: "google",
      adKey: null,
      campaignId: "g1",
      adAccountId: "1234567890",
      networkData: networkData({
        linkClicks: null,
        reach: null,
        conversions: 2.5,
        conversionsValue: 300,
        allConversions: 4,
        ...patch,
      }),
    })
  const campaigns = (
    coverage: Partial<CellContext["report"]["networkCoverage"][number]> = {},
  ) =>
    context({ level: "campaign", networkCoverage: [googleCoverage(coverage)] })

  test("its conversion columns show Google's numbers; Meta does not have them", () => {
    expect(text(rowCell("gconv", googleCampaign(), campaigns()))).toBe("2.5")
    expect(text(rowCell("gcval", googleCampaign(), campaigns()))).toBe(
      "$300.00",
    )
    expect(text(rowCell("gall", googleCampaign(), campaigns()))).toBe("4")
    expect(reason(rowCell("gconv", attributedRow(), context()))).toBe(
      'ads.attributed.missing.unsupported {"network":"Meta"}',
    )
    expect(sortKeyOf("gconv", null)).toBe("conversions")
    expect(sortKeyOf("gcval", null)).toBe("conversionsValue")
  })

  test("reach: a campaign's own within 92 days, a dash with the reason over it or below campaigns", () => {
    expect(
      text(rowCell("reach", googleCampaign({ reach: 900 }), campaigns())),
    ).toBe("900")
    expect(
      reason(
        rowCell(
          "reach",
          googleCampaign(),
          campaigns({ reachNotRead: "rangeTooLong" }),
        ),
      ),
    ).toBe('ads.attributed.missing.reachRangeTooLong {"network":"Google"}')
    const adGroups = context({
      level: "adSet",
      networkCoverage: [googleCoverage({ dataLevel: "adSet" })],
    })
    expect(reason(rowCell("reach", googleCampaign(), adGroups))).toBe(
      'ads.attributed.missing.unsupportedHere {"network":"Google","levels":"ads.attributed.levels.campaign"}',
    )
  })

  test("a shared budget says how many campaigns use it; remaining is not Google's", () => {
    const row = googleCampaign({
      budget: {
        ownerLevel: "campaign",
        ownerId: "g1",
        period: "daily",
        amount: 20,
        remaining: null,
        currency: "USD",
        sharedCampaignCount: 3,
      },
    })

    expect(rowCell("bud", row, campaigns())).toEqual({
      kind: "text",
      text: "$20.00",
      notes: [
        "ads.attributed.budget.daily",
        'ads.attributed.budget.shared {"count":3}',
      ],
    })
    expect(reason(rowCell("left", row, campaigns()))).toBe(
      'ads.attributed.missing.unsupported {"network":"Google"}',
    )
  })

  test("an unnamed ad shows its type in words and its id; an untranslated type as Google names it", () => {
    const known = new Set(["ads.attributed.adTypes.RESPONSIVE_SEARCH_AD"])
    const translate = Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key,
      { has: (key: string) => known.has(key) },
    ) as unknown as ReturnType<typeof useTranslations>
    const row = (type: string) =>
      attributedRow({
        network: "google",
        adKey: "ag~77",
        name: `${type} 77`,
        unnamedAd: { type, id: "77" },
      })

    expect(
      formatAttributedRowName(row("RESPONSIVE_SEARCH_AD"), "ad", translate),
    ).toBe(
      'ads.attributed.row.unnamedAd {"type":"ads.attributed.adTypes.RESPONSIVE_SEARCH_AD","id":"77"}',
    )
    expect(
      formatAttributedRowName(row("DEMAND_GEN_VIDEO_AD"), "ad", translate),
    ).toBe(
      'ads.attributed.row.unnamedAd {"type":"DEMAND_GEN_VIDEO_AD","id":"77"}',
    )
  })

  test("a campaign drills into its ad groups; a Performance Max campaign has nothing under it", () => {
    const report = attributedReport({
      level: "campaign",
      networkCoverage: [
        googleCoverage({ performanceMaxCampaignIds: ["pmax"] }),
      ],
    })

    expect(drillTargetOf(googleCampaign(), report)).toEqual({
      level: "adSet",
      campaignId: "g1",
      adSetId: null,
    })
    expect(
      drillTargetOf({ ...googleCampaign(), campaignId: "pmax" }, report),
    ).toBeNull()
  })
})

describe("TikTok", () => {
  const ALL = ["campaign", "adSet", "ad"] as const
  const sum = (totals: "sameCurrency" | "singleNetwork") => ({
    levels: [...ALL],
    aggregation: "sum" as const,
    totals,
  })
  const tiktokCapabilities = {
    network: "tiktok" as const,
    levels: [...ALL],
    columns: {
      spend: sum("sameCurrency"),
      reach: {
        levels: [...ALL],
        aggregation: "none" as const,
        totals: "none" as const,
      },
      clicks: sum("singleNetwork"),
      tiktokDirectMessageConversations: sum("singleNetwork"),
      tiktokMessagingAppConversations: sum("singleNetwork"),
    },
    actions: {},
    operations: [],
  }
  const tiktokCoverage = (
    patch: Partial<CellContext["report"]["networkCoverage"][number]> = {},
  ): CellContext["report"]["networkCoverage"][number] => ({
    network: "tiktok",
    state: "connected",
    dataLevel: "ad",
    metricBasis: "native",
    timezone: "Asia/Ho_Chi_Minh",
    dataAsOf: null,
    isStale: false,
    gmvMaxNotIncluded: true,
    ...patch,
  })
  const tiktokAd = (patch: Partial<NetworkData> = {}) =>
    attributedRow({
      key: "tiktok:v2-1",
      network: "tiktok",
      adKey: "v2-1",
      adAccountId: "700",
      networkData: networkData({
        currency: "VND",
        linkClicks: null,
        tiktokDirectMessageConversations: 12,
        tiktokMessagingAppConversations: 6,
        ...patch,
      }),
    })
  const ads = (
    coverage: Partial<CellContext["report"]["networkCoverage"][number]> = {},
  ) =>
    context({
      networkCoverage: [
        ...attributedReport().networkCoverage,
        tiktokCoverage(coverage),
      ],
      networkCapabilities: [
        ...attributedReport().networkCapabilities,
        tiktokCapabilities,
      ],
    })

  test("its two conversation numbers are two columns; other networks do not have them", () => {
    expect(text(rowCell("ttdm", tiktokAd(), ads()))).toBe("12")
    expect(text(rowCell("ttapp", tiktokAd(), ads()))).toBe("6")
    expect(reason(rowCell("ttdm", attributedRow(), ads()))).toBe(
      'ads.attributed.missing.unsupported {"network":"Meta"}',
    )
    expect(sortKeyOf("ttdm", null)).toBe("tiktokDirectMessageConversations")
    expect(sortKeyOf("ttapp", null)).toBe("tiktokMessagingAppConversations")
  })

  test("clicks are TikTok's own clicks; reach over 365 days is a dash with the reason", () => {
    expect(text(rowCell("click", tiktokAd(), ads()))).toBe("25")
    expect(
      reason(
        rowCell(
          "reach",
          tiktokAd({ reach: null }),
          ads({ reachNotRead: "readInParts" }),
        ),
      ),
    ).toBe('ads.attributed.missing.reachReadInParts {"network":"TikTok"}')
  })
})

describe("network-only columns", () => {
  const all = [
    "conv",
    "spend",
    "ttdm",
    "ttapp",
    "gconv",
    "newmsg",
    "cmt",
  ] as const

  test("with a network picked, only the columns that network has stay", () => {
    expect(columnsFor(all, "google")).toEqual(["conv", "spend", "gconv"])
    expect(columnsFor(all, "tiktok")).toEqual([
      "conv",
      "spend",
      "ttdm",
      "ttapp",
      "cmt",
    ])
    expect(columnsFor(all, "meta")).toEqual(["conv", "spend", "newmsg", "cmt"])
  })

  test("with every network, every column stays (a row of another network shows a dash)", () => {
    expect(columnsFor(all, null)).toEqual([...all])
  })
})

describe("level noun", () => {
  test("Google's ad set is an ad group; every other level keeps its word", () => {
    expect(levelNounKey("adSet", "google")).toBe("ads.attributed.nouns.adGroup")
    expect(levelNounKey("adSet", "tiktok")).toBe("ads.attributed.nouns.adSet")
    expect(levelNounKey("adSet", null)).toBe("ads.attributed.nouns.adSet")
    expect(levelNounKey("campaign", "google")).toBe(
      "ads.attributed.nouns.campaign",
    )
    expect(levelNounKey("ad", null)).toBe("ads.attributed.nouns.ad")
  })
})

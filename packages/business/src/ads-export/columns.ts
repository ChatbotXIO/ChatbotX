import type {
  AdsOverviewCards,
  AdsViewColumns,
  ContactActivityAdProvider,
} from "@chatbotx.io/database/partials"
import type {
  ConversionMetrics,
  NetworkMetrics,
} from "../ads-analytics/ad-performance-report-schema"
import type {
  AttributedAdsLevel,
  AttributedAdsNetworkCapabilities,
  AttributedAdsSortKey,
  ReadyAdsAttributedAds,
} from "../ads-attribution/attributed-ads-schema"

/**
 * The Ads report's columns, in one place: what each shows, its group (our
 * data on white, the network's on blue), its label and one-line help, which
 * network field it reads (and so, through `networkCapabilities`, which
 * networks and levels have it) and what it sorts by. Ids, presets and the
 * Overview cards are the prototype's (`out/plan/ads-ux-flow.html`); the saved
 * view stores these ids, so they never change meaning.
 */

type Network = ContactActivityAdProvider
type NetworkField = keyof NetworkMetrics | keyof ConversionMetrics
export type CapabilityColumn = keyof AttributedAdsNetworkCapabilities["columns"]
export type ColumnCapability = NonNullable<
  AttributedAdsNetworkCapabilities["columns"][CapabilityColumn]
>

/** Our own numbers of a row and of the totals. */
export type OwnField =
  | "conversations"
  | "phones"
  | "newOrders"
  | "closedOrders"
  | "unknownOrders"
  | "closeRate"
  | "revenue"

export type NetworkFormat = "count" | "money" | "percent" | "decimal"

type ColumnDef =
  | { kind: "own"; group: "own"; field: OwnField; messageKey: OwnField }
  /** Ours divided by the network's spend: needs the network's numbers. */
  | {
      kind: "perSpend"
      group: "own"
      ratio: "costPerClosedOrder" | "revenuePerSpend"
      messageKey: "costPerClosedOrder" | "revenuePerSpend"
    }
  | {
      kind: "metric"
      group: "network"
      field: NetworkField
      /** The networks that fill this column from another field (Meta click columns: link clicks). */
      fieldByNetwork?: Partial<Record<Network, NetworkField>>
      /** The only networks that have this column; absent = every network. */
      networks?: readonly Network[]
      format: NetworkFormat
      messageKey: string
    }
  | {
      kind: "budget"
      group: "network"
      part: "amount" | "remaining"
      messageKey: "budget" | "budgetRemaining"
    }

const own = (field: OwnField): ColumnDef => ({
  kind: "own",
  group: "own",
  field,
  messageKey: field,
})
const metric = (
  field: NetworkField,
  format: NetworkFormat,
  fieldByNetwork?: Partial<Record<Network, NetworkField>>,
  networks?: readonly Network[],
): ColumnDef => ({
  kind: "metric",
  group: "network",
  field,
  format,
  messageKey: field,
  ...(fieldByNetwork ? { fieldByNetwork } : {}),
  ...(networks ? { networks } : {}),
})

/** Drawer order: ours, then the network's. */
export const ADS_COLUMNS = {
  closed: own("closedOrders"),
  newo: own("newOrders"),
  rev: own("revenue"),
  phone: own("phones"),
  conv: own("conversations"),
  rate: own("closeRate"),
  unk: own("unknownOrders"),
  cpo: {
    kind: "perSpend",
    group: "own",
    ratio: "costPerClosedOrder",
    messageKey: "costPerClosedOrder",
  },
  rs: {
    kind: "perSpend",
    group: "own",
    ratio: "revenuePerSpend",
    messageKey: "revenuePerSpend",
  },
  bud: {
    kind: "budget",
    group: "network",
    part: "amount",
    messageKey: "budget",
  },
  spend: metric("spend", "money"),
  left: {
    kind: "budget",
    group: "network",
    part: "remaining",
    messageKey: "budgetRemaining",
  },
  impr: metric("impressions", "count"),
  reach: metric("reach", "count"),
  freq: metric("frequency", "decimal", undefined, ["meta"]),
  // Meta's click columns are its link clicks; the API keeps the all-click fields.
  click: metric("clicks", "count", { meta: "linkClicks" }),
  cpm: metric("cpm", "money"),
  ctr: metric("ctr", "percent", { meta: "linkCtr" }),
  newmsg: metric("newMessagingConversations", "count", undefined, ["meta"]),
  start: metric("messagingConversationsStarted", "count", undefined, [
    "meta",
    "google",
  ]),
  leads: metric("leads", "count", undefined, ["meta"]),
  cpc: metric("cpc", "money", { meta: "linkCpc" }),
  buy: metric("purchases", "count"),
  bval: metric("purchaseValue", "money"),
  roas: metric("purchaseRoas", "decimal"),
  cmt: metric("comments", "count", undefined, ["meta", "tiktok"]),
  // Google's own conversion columns (Google may count part of a conversion).
  gconv: metric("conversions", "decimal", undefined, ["google"]),
  gcval: metric("conversionsValue", "money", undefined, ["google"]),
  gall: metric("allConversions", "decimal", undefined, ["google"]),
  // TikTok's two conversation numbers, never added together or to ours.
  ttdm: metric("tiktokDirectMessageConversations", "count", undefined, [
    "tiktok",
  ]),
  ttapp: metric("tiktokMessagingAppConversations", "count", undefined, [
    "tiktok",
  ]),
} as const satisfies Record<string, ColumnDef>

export type AdsColumnId = keyof typeof ADS_COLUMNS
export const ADS_COLUMN_IDS = Object.keys(ADS_COLUMNS) as AdsColumnId[]

export const columnDef = (id: AdsColumnId): ColumnDef => ADS_COLUMNS[id]

export const columnLabelKey = (id: AdsColumnId): string =>
  `ads.attributed.columns.${ADS_COLUMNS[id].messageKey}`
/** Columns whose title says it all: no help icon, no help line. */
const COLUMNS_WITHOUT_HELP: ReadonlySet<string> = new Set([
  "impressions",
  "purchases",
  "purchaseValue",
  "comments",
  "costPerClosedOrder",
])
export const columnHelpKey = (id: AdsColumnId): string | null =>
  COLUMNS_WITHOUT_HELP.has(ADS_COLUMNS[id].messageKey)
    ? null
    : `ads.attributed.help.${ADS_COLUMNS[id].messageKey}`

/** The five column presets; "performance" is the default and what Reset gives. */
export const ADS_COLUMN_PRESETS = {
  performance: [
    "closed",
    "newo",
    "rev",
    "phone",
    "conv",
    "rate",
    "bud",
    "spend",
    "impr",
    "reach",
    "click",
    "ctr",
    "cpc",
  ],
  leads: ["conv", "phone", "spend", "impr", "click"],
  sales: [
    "closed",
    "newo",
    "rate",
    "rev",
    "cpo",
    "rs",
    "spend",
    "buy",
    "bval",
    "roas",
  ],
  messages: [
    "conv",
    "phone",
    "newmsg",
    "start",
    "ttdm",
    "ttapp",
    "spend",
    "cpc",
  ],
  delivery: [
    "bud",
    "spend",
    "left",
    "impr",
    "reach",
    "click",
    "cpm",
    "ctr",
    "cpc",
    "cmt",
  ],
} as const satisfies Record<string, readonly AdsColumnId[]>
export type AdsColumnPreset = keyof typeof ADS_COLUMN_PRESETS
export const DEFAULT_COLUMNS: readonly AdsColumnId[] =
  ADS_COLUMN_PRESETS.performance

/** The cards "Edit cards" offers on Overview, and the ones it starts with. */
export const OVERVIEW_CARD_IDS = [
  "conv",
  "phone",
  "closed",
  "newo",
  "rate",
  "rev",
  "spend",
  "impr",
  "cpm",
  "cpo",
  "rs",
] as const satisfies readonly AdsColumnId[]
export type OverviewCardId = (typeof OVERVIEW_CARD_IDS)[number]
export const DEFAULT_OVERVIEW_CARDS: readonly OverviewCardId[] = [
  "conv",
  "phone",
  "closed",
  "rev",
  "spend",
  "impr",
  "cpm",
  "cpo",
]

/**
 * The columns that exist for the network picked in the filter: a column only
 * some networks have (TikTok's conversations, Google's conversions) is dropped
 * when another network is picked. With no network picked every column stays:
 * a row of a network without it shows "-".
 */
export const columnsFor = (
  columns: readonly AdsColumnId[],
  network: Network | null,
): AdsColumnId[] =>
  columns.filter((id) => {
    const def = columnDef(id)
    return (
      network === null ||
      def.kind !== "metric" ||
      (def.networks?.includes(network) ?? true)
    )
  })

/** The saved ids this registry still knows, once each, in their saved order. */
function knownIds<T extends string>(
  saved: readonly string[],
  known: readonly T[],
): T[] {
  const ids = new Set<string>(known)
  return [...new Set(saved)].filter((id): id is T => ids.has(id))
}

/** The saved columns, without ids no longer known; none left (or none saved) is the default. */
export function resolveColumns(
  saved: AdsViewColumns | null | undefined,
): AdsColumnId[] {
  const ids = knownIds(saved?.visible ?? [], ADS_COLUMN_IDS)
  return ids.length > 0 ? ids : [...DEFAULT_COLUMNS]
}

/** The saved cards, without ids no longer known; none left (or none saved) is the default. */
export function resolveOverviewCards(
  saved: AdsOverviewCards | null | undefined,
): OverviewCardId[] {
  const ids = knownIds(saved?.visible ?? [], OVERVIEW_CARD_IDS)
  return ids.length > 0 ? ids : [...DEFAULT_OVERVIEW_CARDS]
}

/** The network field a metric column reads for `network`. */
export const fieldFor = (
  def: Extract<ColumnDef, { kind: "metric" }>,
  network: Network,
): NetworkField => def.fieldByNetwork?.[network] ?? def.field

/** The capability a column needs from a network: its field, or the budget's. */
export function capabilityColumn(
  def: Extract<ColumnDef, { kind: "metric" | "budget" }>,
  network: Network,
): CapabilityColumn {
  if (def.kind === "budget") {
    return def.part === "amount" ? "budget" : "budgetRemaining"
  }
  return fieldFor(def, network)
}

/** What `network` says about a column in this report; undefined when it does not have it. */
export const capabilityOf = (
  report: Pick<ReadyAdsAttributedAds, "networkCapabilities">,
  network: Network,
  column: CapabilityColumn,
): ColumnCapability | undefined =>
  report.networkCapabilities.find((entry) => entry.network === network)
    ?.columns[column]

export const supportsLevel = (
  capability: ColumnCapability | undefined,
  level: AttributedAdsLevel,
): capability is ColumnCapability => capability?.levels.includes(level) ?? false

/**
 * What a column header sorts by over the whole list, or null. A column read
 * from different fields per network (clicks) sorts only with one network
 * picked: otherwise rows would be ordered by a number they do not show.
 */
export function sortKeyOf(
  id: AdsColumnId,
  network: Network | null,
): AttributedAdsSortKey | null {
  const def = columnDef(id)
  if (def.kind === "own") {
    return def.field
  }
  if (def.kind !== "metric") {
    return null
  }
  if (!def.fieldByNetwork) {
    return def.field
  }
  return network ? fieldFor(def, network) : null
}

/** The columns as the table shows them: ours first, then the network's, each in the chosen order. */
export const displayColumns = (
  columns: readonly AdsColumnId[],
): AdsColumnId[] => [
  ...columns.filter((id) => columnDef(id).group === "own"),
  ...columns.filter((id) => columnDef(id).group === "network"),
]

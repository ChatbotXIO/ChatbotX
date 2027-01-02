import { sumNetworkMetrics } from "../ads-analytics/ad-performance-report-rows"
import { statusGroupOfRow } from "../ads-attribution/attributed-ads-rows"
import type { AttributedAdsRow } from "../ads-attribution/attributed-ads-schema"
import {
  addRevenue,
  NOT_COUNTED_ORDER_COUNTS,
  orderCountMetricsOf,
  sumOrderCounts,
} from "../ads-attribution/time-report-orders"
import type {
  AdsCreative,
  CreativeState,
  CreativeStatusFilter,
  ReadyAdsCreatives,
} from "./schema"

/** A Meta ad row of the report: it has its ad id. */
export type AdRow = AttributedAdsRow & { adKey: string }

const isMetaAdRow = (row: AttributedAdsRow): row is AdRow =>
  row.network === "meta" && row.adKey !== null

/** The ads of one creative, most spend first (Meta is asked about the first that is not deleted, for the creative's content). */
export type CreativeGroup = {
  creativeId: string
  name: string | null
  /** The scoped ads that contribute to the creative. */
  rows: AdRow[]
  state: CreativeState
}

const spendOf = (row: AttributedAdsRow): number => row.networkData?.spend ?? 0

const bySpendThenKey = (a: AttributedAdsRow, b: AttributedAdsRow): number =>
  spendOf(b) - spendOf(a) || (a.key < b.key ? -1 : 1)

/** `on` when any ad is on, `off` when every ad is off or deleted, else `unknown` (no ad is on and some ad's state is not known). */
export function creativeStateOf(
  rows: readonly AttributedAdsRow[],
): CreativeState {
  const groups = rows.map((row) => statusGroupOfRow(row))
  if (groups.includes("on")) {
    return "on"
  }
  return groups.every((group) => group === "off" || group === "deleted")
    ? "off"
    : "unknown"
}

/**
 * The scoped ads grouped by their Meta creative. An ad whose creative Meta did
 * not return belongs to no group: it is counted (`withoutCreative`) so the
 * page can say how much spend the creatives do not explain.
 */
export function groupRowsByCreative(rows: readonly AttributedAdsRow[]): {
  groups: CreativeGroup[]
  withoutCreative: ReadyAdsCreatives["adsWithoutCreative"]
} {
  const byCreative = new Map<string, AdRow[]>()
  const withoutCreative = { count: 0, spend: 0 }
  for (const row of rows) {
    if (!isMetaAdRow(row)) {
      continue
    }
    if (row.creativeId === null) {
      withoutCreative.count += 1
      withoutCreative.spend += spendOf(row)
      continue
    }
    const members = byCreative.get(row.creativeId)
    if (members) {
      members.push(row)
    } else {
      byCreative.set(row.creativeId, [row])
    }
  }
  const groups = [...byCreative].map(([creativeId, members]) => {
    const sorted = members.sort(bySpendThenKey)
    return {
      creativeId,
      name:
        sorted.find((row) => row.creativeName !== null)?.creativeName ?? null,
      rows: sorted,
      state: creativeStateOf(sorted),
    }
  })
  return { groups, withoutCreative }
}

/** The creative's name or id, or the name or id of one of its ads, contains the text. */
export function matchesCreativeSearch(
  group: CreativeGroup,
  needle: string,
): boolean {
  return [
    group.name,
    group.creativeId,
    ...group.rows.flatMap((row) => [row.name, row.adKey]),
  ].some((value) => value?.toLowerCase().includes(needle))
}

export const creativeStatusCountsOf = (
  groups: readonly CreativeGroup[],
): ReadyAdsCreatives["statusCounts"] => {
  const counts = { on: 0, off: 0, unknown: 0 }
  for (const group of groups) {
    counts[group.state] += 1
  }
  return counts
}

/** `allButDeleted` leaves out only a creative whose ads are all deleted. */
export function matchesCreativeStatus(
  group: CreativeGroup,
  status: CreativeStatusFilter,
): boolean {
  switch (status) {
    case "all":
      return true
    case "allButDeleted":
      return !group.rows.every((row) => statusGroupOfRow(row) === "deleted")
    default:
      return group.state === status
  }
}

/** What decides whether our numbers and Meta's cover the same days and the whole range. */
export type MetricsContext = {
  counted: { conversations: boolean; orders: boolean }
  phoneCountMode: ReadyAdsCreatives["phoneCountMode"]
  /** Our conversations are counted for the whole range (`coverage.complete`). */
  isConversationsComplete: boolean
  /** The workspace timezone (our days) is the ad account's (Meta's days). */
  isSameTimezone: boolean
}

type Numbers = Pick<
  AdsCreative,
  "metrics" | "ours" | "phonesUnavailable" | "deliveredInRange"
>

/**
 * A creative's numbers, or the totals' (the same function, over the ads of
 * one or of many creatives): Meta's are the ads' summed with their ratios
 * recomputed, ours are sums of the ads' (orders and revenue as in the report's
 * parent rows). Distinct phone counts are not additive: `perContact` gives
 * null with the reason, `perMessage` and `perAdClick` are summed (a click's
 * key names one ad, so no phone is in two ads: `buildFactPayload` takes the
 * ad and the click from the same touch, see `ads-attribution-fact-payload.test.ts`).
 */
export function creativeNumbersOf(
  rows: readonly AttributedAdsRow[],
  context: MetricsContext,
): Numbers {
  const network = sumNetworkMetrics(
    rows.flatMap((row) => (row.networkData ? [row.networkData] : [])),
  )
  const { counted } = context
  const conversations = counted.conversations
    ? rows.reduce((sum, row) => sum + (row.conversations ?? 0), 0)
    : null
  const isPhonesAdditive = context.phoneCountMode !== "perContact"
  const revenue = new Map<string, bigint>()
  for (const row of rows) {
    for (const entry of row.revenueByCurrency ?? []) {
      addRevenue(revenue, entry.currency, entry.amount)
    }
  }
  const { spend } = network
  const cost = (() => {
    if (!context.isConversationsComplete || conversations === null) {
      return { value: null, reason: "partlyCounted" } as const
    }
    if (!context.isSameTimezone) {
      return { value: null, reason: "timezoneMismatch" } as const
    }
    return conversations > 0
      ? ({ value: spend / conversations, reason: null } as const)
      : ({ value: null, reason: "noConversations" } as const)
  })()
  return {
    metrics: {
      spend,
      impressions: network.impressions,
      clicks: network.clicks,
      ctr: network.ctr,
      cpc: network.cpc,
      cpm: network.cpm,
      linkClicks: network.linkClicks,
      linkCtr: network.linkCtr,
      linkCpc: network.linkCpc,
      messagingConversationsStarted: network.messagingConversationsStarted,
      purchases: network.purchases,
      purchaseValue: network.purchaseValue,
    },
    ours: {
      conversations,
      phones:
        counted.conversations && isPhonesAdditive
          ? rows.reduce((sum, row) => sum + (row.phones ?? 0), 0)
          : null,
      ...(counted.orders
        ? orderCountMetricsOf(sumOrderCounts(rows), revenue)
        : NOT_COUNTED_ORDER_COUNTS),
      costPerConversation: cost,
    },
    phonesUnavailable: isPhonesAdditive ? null : "perContactNotAdditive",
    deliveredInRange: spend > 0,
  }
}

import type {
  AttributedAdsLevel,
  AttributedAdsNetworkCoverage,
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"

export type AttributedAdsTotals = ReadyAdsAttributedAds["totals"]
export type AttributedNetworkReason = NonNullable<
  AttributedAdsNetworkCoverage["reason"]
>

/** Our columns, in table order (white, "Data from ChatbotX"). */
export const OWN_COLUMNS = [
  "conversations",
  "phones",
  "newOrders",
  "closedOrders",
  "unknownOrders",
  "closeRate",
  "revenue",
] as const
export type OwnColumn = (typeof OWN_COLUMNS)[number]

/** The network's columns, in table order (blue, "Data from the ad network"). */
export const NETWORK_COLUMNS = [
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
] as const
export type NetworkColumn = (typeof NETWORK_COLUMNS)[number]

/** Columns whose total is added across networks; the rest only with one network picked. */
const ALWAYS_TOTALLED: ReadonlySet<NetworkColumn> = new Set([
  "spend",
  "impressions",
  "cpm",
])

/** Whether the totals row shows a network column: clicks, CTR and CPC only when one network is picked. */
export const hasNetworkTotal = (
  column: NetworkColumn,
  network: ContactActivityAdProvider | null,
): boolean => ALWAYS_TOTALLED.has(column) || network !== null

/** Every currency an amount sort can compare in: our revenue's and the networks', sorted. */
export function sortCurrencies(totals: AttributedAdsTotals): string[] {
  const currencies = new Set([
    ...(totals.revenueByCurrency ?? []).map((entry) => entry.currency),
    ...totals.networkByCurrency.map((entry) => entry.currency),
  ])
  return [...currencies].sort()
}

/** What a row is called when the network gave no name: never empty. */
export type RowNameParts =
  | { kind: "name"; name: string }
  | { kind: "unknownAd" | "unknownCampaign" }
  | { kind: "adId"; network: ContactActivityAdProvider | null; id: string }
  | { kind: "googleAd"; adGroupId: string; adId: string }
  | {
      kind: "campaignId"
      network: ContactActivityAdProvider | null
      id: string
    }

/** The row's name, or its kind and id when the network did not return one. */
export function rowNameParts(
  row: Pick<AttributedAdsRow, "name" | "adKey" | "campaignId" | "network">,
  level: AttributedAdsLevel,
): RowNameParts {
  if (row.name) {
    return { kind: "name", name: row.name }
  }
  if (level === "campaign") {
    return row.campaignId
      ? { kind: "campaignId", network: row.network, id: row.campaignId }
      : { kind: "unknownCampaign" }
  }
  if (!row.adKey) {
    return { kind: "unknownAd" }
  }
  // Google keys are `<adGroupId>~<adId>` (adKeyOf).
  const [adGroupId, adId] = row.adKey.split("~")
  if (row.network === "google" && adGroupId && adId) {
    return { kind: "googleAd", adGroupId, adId }
  }
  return { kind: "adId", network: row.network, id: row.adKey }
}

/** Why a row has no network numbers. */
export type MissingNetworkReason =
  | { kind: "noNetwork" }
  | { kind: "notConnected"; network: ContactActivityAdProvider }
  | {
      kind: "unavailable"
      network: ContactActivityAdProvider
      reason: AttributedNetworkReason | null
    }
  | { kind: "campaignOnly"; network: ContactActivityAdProvider }
  | { kind: "notReturned"; network: ContactActivityAdProvider }

export function missingNetworkReason(
  row: Pick<AttributedAdsRow, "network">,
  level: AttributedAdsLevel,
  coverage: readonly AttributedAdsNetworkCoverage[],
): MissingNetworkReason {
  const { network } = row
  if (network === null) {
    return { kind: "noNetwork" }
  }
  const entry = coverage.find((item) => item.network === network)
  if (!entry || entry.state === "notConnected") {
    return { kind: "notConnected", network }
  }
  if (entry.state === "unavailable") {
    return { kind: "unavailable", network, reason: entry.reason ?? null }
  }
  if (level === "ad" && entry.dataLevel === "campaign") {
    return { kind: "campaignOnly", network }
  }
  return { kind: "notReturned", network }
}

/** The networks whose numbers are not in, for the notice above the table (one network missing never hides the others). */
export const missingNetworks = (
  coverage: readonly AttributedAdsNetworkCoverage[],
): AttributedAdsNetworkCoverage[] =>
  coverage.filter((entry) => entry.state !== "connected" || entry.isStale)

/** Whether the counted range reaches past the instant after which numbers can still change. */
export const isProvisionalRange = (
  report: Pick<ReadyAdsAttributedAds, "effectiveRange" | "provisionalSince">,
): boolean =>
  new Date(report.effectiveRange.to) > new Date(report.provisionalSince)

/** The whole days counted, as their first and last day in the workspace timezone. */
export function wholeDayLabels(
  report: Pick<ReadyAdsAttributedAds, "effectiveRange" | "timezone">,
  locale: string,
): { from: string; to: string } {
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: report.timezone,
  })
  return {
    from: format.format(new Date(report.effectiveRange.from)),
    // `to` is exclusive: the last day is the one before it.
    to: format.format(
      new Date(new Date(report.effectiveRange.to).getTime() - 1),
    ),
  }
}

/** A network's click-through rate (a percentage, 2.5 = 2.5%). */
export const formatCtr = (locale: string, value: number): string =>
  new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(value / 100)

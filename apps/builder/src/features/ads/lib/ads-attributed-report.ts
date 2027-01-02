import type {
  AttributedAdsLevel,
  AttributedAdsNetworkCoverage,
  AttributedAdsRow,
  AttributedStatusFilter,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import type { useTranslations } from "next-intl"
import { networkLabel } from "./ads-time-report"

export type AttributedAdsTotals = ReadyAdsAttributedAds["totals"]

/** Every currency an amount sort can compare in: our revenue's and the networks', sorted. */
export function sortCurrencies(totals: AttributedAdsTotals): string[] {
  const currencies = new Set([
    ...(totals.revenueByCurrency ?? []).map((entry) => entry.currency),
    ...totals.networkByCurrency.map((entry) => entry.currency),
  ])
  return [...currencies].sort()
}

type Translate = ReturnType<typeof useTranslations>

/** The status filter's choices in words: the Campaigns tab's labels where it has them. */
export const ATTRIBUTED_STATUS_LABEL_KEYS = {
  allButDeleted: "ads.performance.statusFilter.all",
  on: "ads.attributed.statusFilter.on",
  off: "ads.attributed.statusFilter.off",
  deleted: "ads.performance.status.deleted",
  all: "ads.attributed.statusFilter.all",
} as const satisfies Record<AttributedStatusFilter, string>

/** A Google ad type (`AdType`) in words; a type without a translation shows as Google names it. */
const adTypeLabel = (type: string, t: Translate): string => {
  const key = `ads.attributed.adTypes.${type}`
  return t.has(key) ? t(key) : type
}

/** The row's name, or its kind and id when the network did not return one: never empty. */
export function formatAttributedRowName(
  row: Pick<
    AttributedAdsRow,
    "name" | "adKey" | "campaignId" | "adSetId" | "network"
  > &
    Partial<Pick<AttributedAdsRow, "unnamedAd">>,
  level: AttributedAdsLevel,
  t: Translate,
): string {
  // A Google ad with no name (most types have none): its type and id.
  if (row.unnamedAd) {
    return t("ads.attributed.row.unnamedAd", {
      type: adTypeLabel(row.unnamedAd.type, t),
      id: row.unnamedAd.id,
    })
  }
  if (row.name) {
    return row.name
  }
  if (level === "campaign") {
    return row.campaignId
      ? t("ads.attributed.row.campaignWithId", {
          network: networkLabel(row.network, t),
          id: row.campaignId,
        })
      : t("ads.attributed.row.unknownCampaign")
  }
  if (level === "adSet") {
    if (row.adSetId && row.network === "google") {
      return t("ads.attributed.row.adGroupWithId", { id: row.adSetId })
    }
    return row.adSetId
      ? t("ads.attributed.row.adSetWithId", {
          network: networkLabel(row.network, t),
          id: row.adSetId,
        })
      : t("ads.attributed.row.unknownAdSet")
  }
  if (!row.adKey) {
    return t("ads.attributed.row.unknownAd")
  }
  // Google keys are `<adGroupId>~<adId>` (adKeyOf).
  const [adGroupId, adId] = row.adKey.split("~")
  if (row.network === "google" && adGroupId && adId) {
    return t("ads.attributed.row.googleAdWithId", { adId, adGroupId })
  }
  return t("ads.attributed.row.adWithId", {
    network: networkLabel(row.network, t),
    id: row.adKey,
  })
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

/** A Google Performance Max campaign: Google has no ad group and no ad under it. */
export const isPerformanceMaxRow = (
  row: Pick<AttributedAdsRow, "network" | "campaignId">,
  report: Pick<ReadyAdsAttributedAds, "networkCoverage">,
): boolean =>
  row.campaignId !== null &&
  (report.networkCoverage
    .find((entry) => entry.network === row.network)
    ?.performanceMaxCampaignIds?.includes(row.campaignId) ??
    false)

/** Where a row's name leads: a campaign to its ad sets (or its ads when its network has no ad sets), an ad set to its ads; null for an ad, an unknown row or a campaign with nothing under it (Performance Max). */
export function drillTargetOf(
  row: Pick<AttributedAdsRow, "network" | "campaignId" | "adSetId">,
  report: Pick<
    ReadyAdsAttributedAds,
    "level" | "networkCapabilities" | "networkCoverage"
  >,
): {
  level: AttributedAdsLevel
  campaignId: string | null
  adSetId: string | null
} | null {
  if (
    report.level === "campaign" &&
    row.campaignId &&
    !isPerformanceMaxRow(row, report)
  ) {
    const levels = report.networkCapabilities.find(
      (entry) => entry.network === row.network,
    )?.levels
    return {
      level: levels && !levels.includes("adSet") ? "ad" : "adSet",
      campaignId: row.campaignId,
      adSetId: null,
    }
  }
  if (report.level === "adSet" && row.adSetId) {
    return { level: "ad", campaignId: row.campaignId, adSetId: row.adSetId }
  }
  return null
}

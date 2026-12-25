import type {
  GoogleAdsCampaignBudget,
  GoogleAdsEntity,
  GoogleAdsLevelMetrics,
  GoogleAdsLevelPurchases,
  GoogleAdsReportLevel,
} from "@chatbotx.io/integration-google-ads"
import {
  deliveryRatiosOf,
  networkMetricsOf,
} from "./ad-performance-report-rows"
import type {
  AdsBudget,
  AdsLevel,
  ConversionMetrics,
  NetworkMetrics,
} from "./ad-performance-report-schema"
import type { CampaignStatus } from "./campaign-performance-report-schema"

/**
 * Pure mapping of Google Ads report rows (`integrations/google-ads`
 * `apis/reporting.ts`) to the adapter's rows: cost micros to currency
 * amounts, Google's level names to ours, Google's extra columns.
 */

const MICROS_PER_UNIT = 1_000_000

/** Google sends money in micros of the account currency. */
export const googleMicrosToUnits = (micros: number): number =>
  micros / MICROS_PER_UNIT

/** `metrics.unique_users` is refused for longer ranges (fields/v25/metrics). */
export const GOOGLE_REACH_MAX_DAYS = 92

/** Google calls our "ad set" an ad group. */
export const GOOGLE_LEVEL_OF: Readonly<Record<AdsLevel, GoogleAdsReportLevel>> =
  { campaign: "campaign", adSet: "adGroup", ad: "ad" }

const STATUS_BY_GOOGLE_STATUS: Readonly<Record<string, CampaignStatus>> = {
  ENABLED: "active",
  PAUSED: "paused",
  REMOVED: "deleted",
}

/** Our row status of a Google `status` (the entity's own switch: Google's delivery status is not read). */
export const googleStatusOf = (status: string | null): CampaignStatus =>
  (status !== null && STATUS_BY_GOOGLE_STATUS[status]) || "unknown"

/** What a Google row says beyond the shared row: its conversion columns and notes. */
/** Google's own conversion columns. */
type GoogleConversionMetrics = Pick<
  ConversionMetrics,
  "conversions" | "conversionsValue" | "allConversions"
>

export type GoogleRowNotes = GoogleConversionMetrics & {
  /** A Performance Max campaign: Google has no ad group and no ad under it, so the levels below add up to less. */
  performanceMax: boolean
  /** The campaign budget is shared: by this many campaigns. Null when not shared. */
  sharedBudget: { campaignCount: number } | null
  /** Ads only: Google's ad id and `AdType`. */
  adId: string | null
  adType: string | null
  /** True when Google has no name for the ad (most types have none): `name` is "<AdType> <adId>". */
  nameFromType: boolean
}

/**
 * Google's own budget as ours: DAILY is a daily `amount_micros`, CUSTOM_PERIOD
 * a lifetime `total_amount_micros`. "Remaining" is not read (null).
 */
export function googleBudgetOf(
  campaignId: string,
  budget: GoogleAdsCampaignBudget | null,
  currency: string,
): AdsBudget | null {
  if (!budget) {
    return null
  }
  const owner = { ownerLevel: "campaign", ownerId: campaignId } as const
  if (budget.period === "DAILY" && budget.amountMicros !== null) {
    return {
      ...owner,
      period: "daily",
      amount: googleMicrosToUnits(budget.amountMicros),
      remaining: null,
      currency,
    }
  }
  if (budget.period === "CUSTOM_PERIOD" && budget.totalAmountMicros !== null) {
    return {
      ...owner,
      period: "lifetime",
      amount: googleMicrosToUnits(budget.totalAmountMicros),
      remaining: null,
      currency,
    }
  }
  return null
}

export const sharedBudgetOf = (
  budget: GoogleAdsCampaignBudget | null,
): GoogleRowNotes["sharedBudget"] =>
  budget?.explicitlyShared ? { campaignCount: budget.referenceCount } : null

/**
 * The shared metrics of a Google row. No row is no delivery (0 cost, every
 * other number null). Clicks are all clicks (Google has no link click), the
 * ratios come from the sums as in every report. A missing purchase row is 0:
 * Google leaves rows with only zero metrics out.
 */
export function googleNetworkMetricsOf(
  row: GoogleAdsLevelMetrics | undefined,
  purchases: GoogleAdsLevelPurchases | undefined,
): NetworkMetrics {
  if (!row) {
    return networkMetricsOf(undefined)
  }
  const spend = googleMicrosToUnits(row.costMicros)
  const purchaseValue = purchases?.conversionsValue ?? 0
  return {
    ...networkMetricsOf(undefined),
    spend,
    impressions: row.impressions,
    clicks: row.clicks,
    ...deliveryRatiosOf({
      spend,
      impressions: row.impressions,
      clicks: row.clicks,
    }),
    reach: row.uniqueUsers,
    messagingConversationsStarted: row.messageChats,
    purchases: purchases?.conversions ?? 0,
    purchaseValue,
    purchaseRoas: spend > 0 ? purchaseValue / spend : null,
  }
}

export const googleConversionMetricsOf = (
  row: GoogleAdsLevelMetrics | undefined,
): GoogleConversionMetrics =>
  row
    ? {
        conversions: row.conversions,
        conversionsValue: row.conversionsValue,
        allConversions: row.allConversions,
      }
    : { conversions: null, conversionsValue: null, allConversions: null }

/** A Google ad without a name shows its type and id (quang-cao-9); others keep their name. */
export function googleDisplayNameOf(
  ref: Pick<GoogleAdsEntity, "level" | "name" | "adId" | "adType">,
): { name: string | null; nameFromType: boolean } {
  if (ref.level !== "ad" || ref.name) {
    return { name: ref.name, nameFromType: false }
  }
  return {
    name: `${ref.adType ?? "UNKNOWN"} ${ref.adId ?? ""}`.trim(),
    nameFromType: true,
  }
}

export const isPerformanceMax = (channelType: string | null): boolean =>
  channelType === "PERFORMANCE_MAX"

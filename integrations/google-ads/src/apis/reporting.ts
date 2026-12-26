import type { z } from "zod"
import type { GoogleAdsCredentials } from "../lib/http-client"
import type {
  GoogleAdsCampaignBudget,
  GoogleAdsCustomerSummary,
  GoogleAdsEntity,
  GoogleAdsEntityRef,
  GoogleAdsInsightGrain,
  GoogleAdsInsightRow,
  GoogleAdsInventoryEntity,
  GoogleAdsLevelMetrics,
  GoogleAdsLevelMetricsRead,
  GoogleAdsLevelPurchases,
  GoogleAdsReportLevel,
  searchStreamResponseSchema,
} from "../schemas"
import { requireReportRange, searchStream } from "./google-ads"

// Fields: https://developers.google.com/google-ads/api/fields/v25/{campaign,ad_group,ad_group_ad,campaign_budget,metrics,segments}
// (read 2026-12-24). Every request below is ONE searchStream: one operation of
// the developer token's daily quota, however many batches Google streams.

/** More rows than this in one read is refused by the caller (`LIMIT` is one more so the overflow is detectable). */
export const GOOGLE_ADS_LEVEL_ROW_LIMIT = 10_000

type SearchRow = z.infer<
  typeof searchStreamResponseSchema
>[number]["results"][number]

const FROM: Record<GoogleAdsReportLevel, string> = {
  campaign: "campaign",
  adGroup: "ad_group",
  ad: "ad_group_ad",
}

/** What names a row of the level (and its parents). */
const REF_FIELDS: Record<GoogleAdsReportLevel, readonly string[]> = {
  campaign: [
    "campaign.id",
    "campaign.name",
    "campaign.advertising_channel_type",
  ],
  adGroup: ["ad_group.id", "ad_group.name", "campaign.id", "campaign.name"],
  ad: [
    "ad_group_ad.ad.id",
    "ad_group_ad.ad.name",
    "ad_group_ad.ad.type",
    "ad_group.id",
    "ad_group.name",
    "campaign.id",
    "campaign.name",
  ],
}

/** Only the ids, for the purchase read that is joined to the metrics read. */
const ID_FIELDS: Record<GoogleAdsReportLevel, readonly string[]> = {
  campaign: ["campaign.id"],
  adGroup: ["ad_group.id"],
  ad: ["ad_group_ad.ad.id", "ad_group.id"],
}

const STATUS_FIELD: Record<GoogleAdsReportLevel, string> = {
  campaign: "campaign.status",
  adGroup: "ad_group.status",
  ad: "ad_group_ad.status",
}

const BUDGET_FIELDS = [
  "campaign_budget.id",
  "campaign_budget.period",
  "campaign_budget.amount_micros",
  "campaign_budget.total_amount_micros",
  "campaign_budget.explicitly_shared",
  "campaign_budget.reference_count",
] as const

const DELIVERY_METRICS = [
  "metrics.cost_micros",
  "metrics.impressions",
  "metrics.clicks",
  "metrics.conversions",
  "metrics.conversions_value",
  "metrics.all_conversions",
] as const

const LIMIT = `LIMIT ${GOOGLE_ADS_LEVEL_ROW_LIMIT + 1}`

const dateRange = (range: { from: string; to: string }) =>
  `segments.date BETWEEN '${range.from}' AND '${range.to}'`

/**
 * Every campaign, ad group or ad that is not removed, with its status (and a
 * campaign's budget). No date: Google drops the rows whose metrics are all
 * zero once a date is selected, so an entity without delivery comes from here.
 */
function levelEntitiesQuery(level: GoogleAdsReportLevel): string {
  const fields = [
    ...REF_FIELDS[level],
    STATUS_FIELD[level],
    ...(level === "campaign" ? BUDGET_FIELDS : []),
  ]
  return `SELECT ${fields.join(", ")} FROM ${FROM[level]} WHERE ${STATUS_FIELD[level]} != 'REMOVED' ${LIMIT}`
}

/**
 * The inventory sync's read of a level: `levelEntitiesQuery` plus the serving
 * status (`primary_status` and its reasons, campaign and ad group) or the ad's
 * policy approval. Fields: https://developers.google.com/google-ads/api/fields/v25/{campaign,ad_group,ad_group_ad}
 * (docs only, not checked on a real account).
 */
function inventoryEntitiesQuery(level: GoogleAdsReportLevel): string {
  const statusFieldsByLevel: Record<GoogleAdsReportLevel, readonly string[]> = {
    campaign: ["campaign.primary_status", "campaign.primary_status_reasons"],
    adGroup: ["ad_group.primary_status", "ad_group.primary_status_reasons"],
    ad: [
      "ad_group_ad.primary_status",
      "ad_group_ad.primary_status_reasons",
      "ad_group_ad.policy_summary.approval_status",
      "ad_group_ad.policy_summary.review_status",
    ],
  }
  const fields = [
    ...REF_FIELDS[level],
    STATUS_FIELD[level],
    ...statusFieldsByLevel[level],
    ...(level === "campaign" ? BUDGET_FIELDS : []),
  ]
  return `SELECT ${fields.join(", ")} FROM ${FROM[level]} WHERE ${STATUS_FIELD[level]} != 'REMOVED' ${LIMIT}`
}

/**
 * The level's numbers over a range (removed entities with delivery included).
 * `metrics.message_chats` exists for campaigns and ad groups only,
 * `metrics.unique_users` for campaigns only and ranges of at most 92 days.
 */
function levelMetricsQuery(
  level: GoogleAdsReportLevel,
  range: { from: string; to: string },
  withReach: boolean,
): string {
  requireReportRange(range)
  const fields = [
    ...REF_FIELDS[level],
    "customer.currency_code",
    "customer.time_zone",
    ...DELIVERY_METRICS,
    ...(level === "ad" ? [] : ["metrics.message_chats"]),
    ...(level === "campaign" && withReach ? ["metrics.unique_users"] : []),
  ]
  return `SELECT ${fields.join(", ")} FROM ${FROM[level]} WHERE ${dateRange(range)} ${LIMIT}`
}

/**
 * Conversions of the PURCHASE category per entity over a range. A conversion
 * segment cannot sit next to cost or impressions, so it is its own read; a
 * segment in WHERE must also be selected.
 */
function levelPurchasesQuery(
  level: GoogleAdsReportLevel,
  range: { from: string; to: string },
): string {
  requireReportRange(range)
  const fields = [
    ...ID_FIELDS[level],
    "segments.conversion_action_category",
    "metrics.conversions",
    "metrics.conversions_value",
  ]
  return `SELECT ${fields.join(", ")} FROM ${FROM[level]} WHERE ${dateRange(range)} AND segments.conversion_action_category = 'PURCHASE' ${LIMIT}`
}

/**
 * Stored insights (docs only, not checked on a real account): one row per ad
 * and day, or per ad group and hour (`segments.hour` is not available on
 * ads). `segments.date` is in the customer's time zone. Google leaves out the
 * rows whose metrics are all zero once a date is selected, so an entity
 * absent from the answer had no delivery that day. Purchase-category
 * conversions need a second query (a conversion segment cannot sit next to
 * cost) and are not part of this read.
 */
function insightsQuery(
  grain: GoogleAdsInsightGrain,
  range: { from: string; to: string },
): string {
  requireReportRange(range)
  const fields =
    grain === "daily"
      ? ["ad_group.id", "ad_group_ad.ad.id", "segments.date"]
      : ["ad_group.id", "segments.date", "segments.hour"]
  const from = grain === "daily" ? FROM.ad : FROM.adGroup
  return `SELECT ${[...fields, "customer.currency_code", "customer.time_zone", ...DELIVERY_METRICS].join(", ")} FROM ${from} WHERE ${dateRange(range)} ${LIMIT}`
}

const adKeyOf = (adGroupId: string, adId: string) => `${adGroupId}~${adId}`

/** The row's entity at the level, or null when Google left the level's resource out. */
function refOf(
  level: GoogleAdsReportLevel,
  row: SearchRow,
): GoogleAdsEntityRef | null {
  const { campaign, adGroup, adGroupAd } = row
  if (!campaign) {
    return null
  }
  const parents = {
    campaignId: campaign.id,
    campaignName: campaign.name ?? null,
    adId: null,
    adType: null,
    channelType: null,
    adGroupId: null,
    adGroupName: null,
  }
  switch (level) {
    case "campaign":
      return {
        ...parents,
        level,
        id: campaign.id,
        name: campaign.name ?? null,
        channelType: campaign.advertisingChannelType ?? null,
      }
    case "adGroup":
      return adGroup
        ? {
            ...parents,
            level,
            id: adGroup.id,
            name: adGroup.name ?? null,
            adGroupId: adGroup.id,
            adGroupName: adGroup.name ?? null,
          }
        : null
    case "ad":
      return adGroup && adGroupAd
        ? {
            ...parents,
            level,
            id: adKeyOf(adGroup.id, adGroupAd.ad.id),
            name: adGroupAd.ad.name ?? null,
            adId: adGroupAd.ad.id,
            adType: adGroupAd.ad.type ?? null,
            adGroupId: adGroup.id,
            adGroupName: adGroup.name ?? null,
          }
        : null
    default:
      return level satisfies never
  }
}

function statusOf(level: GoogleAdsReportLevel, row: SearchRow): string {
  switch (level) {
    case "campaign":
      return row.campaign?.status ?? "UNKNOWN"
    case "adGroup":
      return row.adGroup?.status ?? "UNKNOWN"
    case "ad":
      return row.adGroupAd?.status ?? "UNKNOWN"
    default:
      return level satisfies never
  }
}

/** The id of a purchase row at the level (an ad is `adGroupId~adId`). */
function idOf(level: GoogleAdsReportLevel, row: SearchRow): string | null {
  switch (level) {
    case "campaign":
      return row.campaign?.id ?? null
    case "adGroup":
      return row.adGroup?.id ?? null
    case "ad":
      return row.adGroup && row.adGroupAd
        ? adKeyOf(row.adGroup.id, row.adGroupAd.ad.id)
        : null
    default:
      return level satisfies never
  }
}

function budgetOf(row: SearchRow): GoogleAdsCampaignBudget | null {
  const budget = row.campaignBudget
  if (!budget) {
    return null
  }
  return {
    id: budget.id ?? null,
    // Proto3 JSON leaves an enum at its default out; Google's default is DAILY.
    period: budget.period ?? "DAILY",
    amountMicros:
      budget.amountMicros === undefined ? null : Number(budget.amountMicros),
    totalAmountMicros:
      budget.totalAmountMicros === undefined
        ? null
        : Number(budget.totalAmountMicros),
    explicitlyShared: budget.explicitlyShared ?? false,
    referenceCount: Number(budget.referenceCount ?? 0),
  }
}

const numberOr = (value: string | number | undefined, fallback: number) =>
  value === undefined ? fallback : Number(value)

export const getLevelEntities = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  level: GoogleAdsReportLevel,
): Promise<GoogleAdsEntity[]> => {
  const results = await searchStream(
    credentials,
    customerId,
    levelEntitiesQuery(level),
  )
  return results.flatMap((row) => {
    const ref = refOf(level, row)
    return ref
      ? [
          {
            ...ref,
            status: statusOf(level, row),
            budget: level === "campaign" ? budgetOf(row) : null,
          },
        ]
      : []
  })
}

export const getInventoryEntities = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  level: GoogleAdsReportLevel,
): Promise<GoogleAdsInventoryEntity[]> => {
  const results = await searchStream(
    credentials,
    customerId,
    inventoryEntitiesQuery(level),
  )
  return results.flatMap((row) => {
    const ref = refOf(level, row)
    if (!ref) {
      return []
    }
    const source = {
      campaign: row.campaign,
      adGroup: row.adGroup,
      ad: row.adGroupAd,
    }[level]
    return [
      {
        ...ref,
        status: statusOf(level, row),
        budget: level === "campaign" ? budgetOf(row) : null,
        primaryStatus: source?.primaryStatus ?? null,
        primaryStatusReasons: source?.primaryStatusReasons ?? [],
        approvalStatus: row.adGroupAd?.policySummary?.approvalStatus ?? null,
        reviewStatus: row.adGroupAd?.policySummary?.reviewStatus ?? null,
      },
    ]
  })
}

export const getCustomerSummary = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
): Promise<GoogleAdsCustomerSummary | null> => {
  const results = await searchStream(
    credentials,
    customerId,
    "SELECT customer.id, customer.descriptive_name, customer.status, customer.currency_code, customer.time_zone FROM customer LIMIT 1",
  )
  const customer = results[0]?.customer
  return customer?.id
    ? {
        id: customer.id,
        name: customer.descriptiveName ?? null,
        currencyCode: customer.currencyCode ?? null,
        timeZone: customer.timeZone ?? null,
        status: customer.status ?? null,
      }
    : null
}

export const getLevelMetrics = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  input: {
    level: GoogleAdsReportLevel
    range: { from: string; to: string }
    withReach: boolean
  },
): Promise<GoogleAdsLevelMetricsRead> => {
  const { level } = input
  const withReach = level === "campaign" && input.withReach
  const results = await searchStream(
    credentials,
    customerId,
    levelMetricsQuery(level, input.range, withReach),
  )
  const rows = results.flatMap((row): GoogleAdsLevelMetrics[] => {
    const ref = refOf(level, row)
    if (!ref) {
      return []
    }
    const metrics = row.metrics
    return [
      {
        ...ref,
        costMicros: numberOr(metrics?.costMicros, 0),
        impressions: numberOr(metrics?.impressions, 0),
        clicks: numberOr(metrics?.clicks, 0),
        conversions: metrics?.conversions ?? 0,
        conversionsValue: metrics?.conversionsValue ?? 0,
        allConversions: metrics?.allConversions ?? 0,
        messageChats:
          level === "ad" ? null : numberOr(metrics?.messageChats, 0),
        uniqueUsers: withReach ? numberOr(metrics?.uniqueUsers, 0) : null,
      },
    ]
  })
  return {
    currencyCode: results[0]?.customer?.currencyCode ?? null,
    timeZone: results[0]?.customer?.timeZone ?? null,
    rows,
  }
}

export const getLevelPurchases = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  input: { level: GoogleAdsReportLevel; range: { from: string; to: string } },
): Promise<GoogleAdsLevelPurchases[]> => {
  const results = await searchStream(
    credentials,
    customerId,
    levelPurchasesQuery(input.level, input.range),
  )
  return results.flatMap((row) => {
    const id = idOf(input.level, row)
    return id
      ? [
          {
            id,
            conversions: row.metrics?.conversions ?? 0,
            conversionsValue: row.metrics?.conversionsValue ?? 0,
          },
        ]
      : []
  })
}

export const getInsightRows = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  input: { grain: GoogleAdsInsightGrain; range: { from: string; to: string } },
): Promise<GoogleAdsInsightRow[]> => {
  const results = await searchStream(
    credentials,
    customerId,
    insightsQuery(input.grain, input.range),
  )
  return results.flatMap((row): GoogleAdsInsightRow[] => {
    const date = row.segments?.date
    const adGroupId = row.adGroup?.id
    if (!(date && adGroupId)) {
      return []
    }
    if (input.grain === "daily" && !row.adGroupAd) {
      return []
    }
    const metrics = row.metrics
    return [
      {
        entityKey: row.adGroupAd
          ? adKeyOf(adGroupId, row.adGroupAd.ad.id)
          : adGroupId,
        date,
        // Proto3 JSON leaves hour 0 out.
        hour: input.grain === "hourly" ? (row.segments?.hour ?? 0) : null,
        costMicros: numberOr(metrics?.costMicros, 0),
        impressions: numberOr(metrics?.impressions, 0),
        clicks: numberOr(metrics?.clicks, 0),
        conversions: metrics?.conversions ?? 0,
        conversionsValue: metrics?.conversionsValue ?? 0,
        allConversions: metrics?.allConversions ?? 0,
      },
    ]
  })
}

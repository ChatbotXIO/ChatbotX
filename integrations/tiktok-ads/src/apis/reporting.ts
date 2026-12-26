import { z } from "zod"
import { getJson } from "../transport"

/**
 * TikTok Marketing API v1.3 reads for the Ads report: the advertiser's
 * currency and timezone, and the synchronous basic report per level. One call
 * is one request: the caller pages, counts every request against the rate
 * limits and decides what a cut answer means.
 *
 * Sources (read 2026-12-24):
 * - Run a synchronous report:
 *   https://business-api.tiktok.com/portal/docs/run-a-synchronous-report/v1.3
 * - Basic reports, supported metrics:
 *   https://business-api.tiktok.com/portal/docs/basic-reports-supported-metrics/v1.3
 * - Basic reports, supported dimensions and filters:
 *   https://business-api.tiktok.com/portal/docs/basic-reports-supported-dimensions/v1.3,
 *   https://business-api.tiktok.com/portal/docs/basic-reports-supported-filters/v1.3
 * - Get ad account details:
 *   https://business-api.tiktok.com/portal/docs/get-ad-account-details/v1.3
 * Every shape here is docs only, not checked on a real account.
 */

/** `page_size` range 1-1,000 (Run a synchronous report, `page_size`). */
export const TIKTOK_PAGE_SIZE = 1000

/** `campaign_ids` takes up to 100 ids (Run a synchronous report; Supported filters). */
export const TIKTOK_FILTER_MAX_IDS = 100

/**
 * The longest `start_date`..`end_date` of one synchronous report, both days
 * included: 365 days without `stat_time_day`, 30 days with it (Run a
 * synchronous report, `start_date`; Reporting FAQ "Data limits").
 */
export const TIKTOK_REPORT_MAX_DAYS = 365
export const TIKTOK_REPORT_MAX_DAYS_BY_DAY = 30

export type TiktokReportLevel = "campaign" | "adGroup" | "ad"

/**
 * Per level: `data_level`, the one ID dimension, the status filter that
 * includes deleted objects (`STATUS_ALL`; the default `STATUS_NOT_DELETE`
 * leaves them out), and the attribute metrics that name the row and its
 * parents ("Attribute metrics": `campaign_id` and `adgroup_name` exist from
 * the ad group level, `adgroup_id` and `ad_name` at the ad level).
 *
 * The ad level groups by `ad_id`, not `ad_id_v2`: messaging metrics are
 * documented for "one ID dimension (advertiser_id / campaign_id / adgroup_id /
 * ad_id)" only (Supported metrics, "Messaging metrics"). For an Upgraded
 * Smart+ ad `ad_id` is one of its creatives; the caller adds the creatives up
 * into the `ad_id_v2` row with `/ad/get/` (`smart_plus_ad_id`).
 */
const LEVELS = {
  campaign: {
    dataLevel: "AUCTION_CAMPAIGN",
    dimension: "campaign_id",
    statusFilter: "campaign_status",
    attributes: ["campaign_name"],
  },
  adGroup: {
    dataLevel: "AUCTION_ADGROUP",
    dimension: "adgroup_id",
    statusFilter: "adgroup_status",
    attributes: ["campaign_id", "campaign_name", "adgroup_name"],
  },
  ad: {
    dataLevel: "AUCTION_AD",
    dimension: "ad_id",
    statusFilter: "ad_status",
    attributes: [
      "campaign_id",
      "campaign_name",
      "adgroup_id",
      "adgroup_name",
      "ad_name",
    ],
  },
} as const satisfies Record<
  TiktokReportLevel,
  {
    dataLevel: string
    dimension: string
    statusFilter: string
    attributes: readonly string[]
  }
>

/**
 * The numbers read (Supported metrics, `basic-reports-supported-metrics`):
 * `spend` "Cost", `impressions`, `reach` (unique users, never added up),
 * `clicks` "Clicks (destination)", `complete_payment` "Purchases (website)",
 * `total_complete_payment_rate` "Purchase value (website)" (the name says
 * rate, the docs say value), `comments` "Paid comments", and the two messaging
 * numbers "Conversations (TikTok direct message)" and "Conversations (Instant
 * messaging app)". CTR, CPC, CPM and ROAS are recomputed from these sums.
 */
export const TIKTOK_REPORT_METRICS = [
  "spend",
  "impressions",
  "reach",
  "clicks",
  "complete_payment",
  "total_complete_payment_rate",
  "comments",
  "messaging_total_conversation_tiktok_direct_message",
  "messaging_total_conversation_instant_messaging_app",
] as const

export type TiktokReportMetrics = {
  spend: number
  impressions: number
  reach: number | null
  clicks: number
  websitePurchases: number | null
  websitePurchaseValue: number | null
  comments: number | null
  directMessageConversations: number | null
  messagingAppConversations: number | null
}

export type TiktokReportRow = {
  /** The level's id: campaign, ad group, or `ad_id` (a creative of an Upgraded Smart+ ad). */
  id: string
  campaignId: string | null
  campaignName: string | null
  adGroupId: string | null
  adGroupName: string | null
  adName: string | null
  metrics: TiktokReportMetrics
}

/** Metric values are strings; `-` is "no consumption or meaningless" (Supported metrics, note). */
const numberOf = (value: unknown): number | null => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== "string" || value.trim() === "" || value === "-") {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value !== "" && value !== "-" ? value : null

const pageInfoSchema = z.object({
  page: z.number(),
  total_page: z.number(),
})

const reportDataSchema = z.object({
  list: z
    .array(
      z.object({
        dimensions: z.record(z.string(), z.unknown()),
        metrics: z.record(z.string(), z.unknown()),
      }),
    )
    .default([]),
  page_info: pageInfoSchema,
})

export type TiktokReportRequest = {
  advertiserId: string
  level: TiktokReportLevel
  /** `YYYY-MM-DD` in the advertiser's timezone, both included. */
  startDate: string
  endDate: string
  /** Only these campaigns (at most `TIKTOK_FILTER_MAX_IDS`): how a cut report is read again. */
  campaignIds?: readonly string[]
  page: number
}

export type TiktokReportPage = {
  rows: TiktokReportRow[]
  totalPage: number
  /** TikTok sent `X-Tt-Ads-Throttle`: only the newest 20,000 ads were reported. */
  truncated: boolean
}

/** The request of one page, as TikTok documents it (exported for the tests). */
export function reportQueryOf(
  request: TiktokReportRequest,
): Record<string, string | number | object> {
  const level = LEVELS[request.level]
  const filtering = [
    {
      field_name: level.statusFilter,
      filter_type: "IN",
      filter_value: JSON.stringify(["STATUS_ALL"]),
    },
    ...(request.campaignIds
      ? [
          {
            field_name: "campaign_ids",
            filter_type: "IN",
            filter_value: JSON.stringify(request.campaignIds),
          },
        ]
      : []),
  ]
  return {
    advertiser_id: request.advertiserId,
    service_type: "AUCTION",
    report_type: "BASIC",
    data_level: level.dataLevel,
    dimensions: [level.dimension],
    metrics: [...level.attributes, ...TIKTOK_REPORT_METRICS],
    filtering,
    start_date: request.startDate,
    end_date: request.endDate,
    page: request.page,
    page_size: TIKTOK_PAGE_SIZE,
  }
}

const metricsOf = (raw: Record<string, unknown>): TiktokReportMetrics => ({
  spend: numberOf(raw.spend) ?? 0,
  impressions: numberOf(raw.impressions) ?? 0,
  reach: numberOf(raw.reach),
  clicks: numberOf(raw.clicks) ?? 0,
  websitePurchases: numberOf(raw.complete_payment),
  websitePurchaseValue: numberOf(raw.total_complete_payment_rate),
  comments: numberOf(raw.comments),
  directMessageConversations: numberOf(
    raw.messaging_total_conversation_tiktok_direct_message,
  ),
  messagingAppConversations: numberOf(
    raw.messaging_total_conversation_instant_messaging_app,
  ),
})

/** `GET /report/integrated/get/`: one page of a level's synchronous basic report. */
export async function readReportPage(
  accessToken: string,
  request: TiktokReportRequest,
): Promise<TiktokReportPage> {
  const level = LEVELS[request.level]
  const { data, throttle } = await getJson({
    endpoint: "report/integrated/get",
    accessToken,
    query: reportQueryOf(request),
    dataSchema: reportDataSchema,
  })
  const rows = data.list.flatMap((entry): TiktokReportRow[] => {
    const id = textOf(entry.dimensions[level.dimension])
    if (id === null) {
      return []
    }
    const { metrics } = entry
    return [
      {
        id,
        campaignId:
          request.level === "campaign" ? id : textOf(metrics.campaign_id),
        campaignName: textOf(metrics.campaign_name),
        adGroupId:
          request.level === "adGroup" ? id : textOf(metrics.adgroup_id),
        adGroupName: textOf(metrics.adgroup_name),
        adName: textOf(metrics.ad_name),
        metrics: metricsOf(metrics),
      },
    ]
  })
  return {
    rows,
    totalPage: data.page_info.total_page,
    truncated: throttle !== null,
  }
}

const advertiserInfoSchema = z.object({
  list: z.array(
    z.object({
      advertiser_id: z.string(),
      name: z.string().nullish(),
      currency: z.string().nullish(),
      timezone: z.string().nullish(),
      status: z.string().nullish(),
    }),
  ),
})

export type TiktokAdvertiserInfo = {
  advertiserId: string
  name: string | null
  /** ISO 4217 (`currency`, e.g. `EUR`). */
  currency: string | null
  /** A TZ database name or a GMT offset name (`timezone`, e.g. `Europe/London`, `Etc/GMT`). */
  timezone: string | null
  /**
   * `status` (Enumeration - Advertiser Status: `STATUS_ENABLE`, `STATUS_DISABLE`,
   * `STATUS_LIMIT`, ...). The ad account's own state, unlike the delivery of its ads.
   */
  status: string | null
}

/** `GET /advertiser/info/`: name, currency and timezone of the advertisers (report days are in this timezone). */
export async function getAdvertiserInfo(
  accessToken: string,
  advertiserIds: readonly string[],
): Promise<TiktokAdvertiserInfo[]> {
  const { data } = await getJson({
    endpoint: "advertiser/info",
    accessToken,
    query: {
      advertiser_ids: advertiserIds,
      fields: ["advertiser_id", "name", "currency", "timezone", "status"],
    },
    dataSchema: advertiserInfoSchema,
  })
  return data.list.map((entry) => ({
    advertiserId: entry.advertiser_id,
    name: entry.name ?? null,
    currency: entry.currency ?? null,
    timezone: entry.timezone ?? null,
    status: entry.status ?? null,
  }))
}

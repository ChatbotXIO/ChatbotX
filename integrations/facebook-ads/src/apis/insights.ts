import { z } from "zod"
import {
  ADS_PAGE_LIMIT,
  DEFAULT_API_VERSION,
  REPORTING_MAX_ROWS,
} from "../constants"
import { rescue } from "../exception"
import {
  type BoundedPages,
  fetchAllPages,
  fetchGraphPages,
  type GraphPagesBounds,
} from "../lib/graph-pagination"
import {
  ALL_ADS_EFFECTIVE_STATUSES,
  MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
} from "../messaging-ads/constants"
import type { MessagingAdInsight } from "../messaging-ads/types"
import {
  type FacebookAccountInsight,
  type FacebookAdInsight,
  type FacebookBreakdownInsight,
  type FacebookReportingAdInsight,
  type FacebookReportingAdSetInsight,
  type FacebookReportingCampaignInsight,
  type FacebookSyncInsightRow,
  facebookAccountInsightSchema,
  facebookAdInsightSchema,
  facebookBreakdownInsightSchema,
  facebookReportingAdInsightSchema,
  facebookReportingAdSetInsightSchema,
  facebookReportingCampaignInsightSchema,
  facebookSyncInsightRowSchema,
  findActionValue,
  graphInsightActionSchema,
  toFiniteNumber,
} from "../schemas"

const graphAdInsightRowSchema = z.object({
  ad_id: z.string().trim().min(1),
  ad_name: z.string().optional(),
  account_currency: z.string().optional(),
  spend: z.union([z.string(), z.number()]).optional(),
  impressions: z.union([z.string(), z.number()]).optional(),
  clicks: z.union([z.string(), z.number()]).optional(),
  date_start: z.string().optional(),
})

export type GetAdInsightsInput = {
  accessToken: string
  adAccountId: string
  since: string
  until: string
  /** When set to 1, requests daily-broken-down rows (adds `date_start`). */
  timeIncrement?: 1
}

export function getAdInsights({
  accessToken,
  adAccountId,
  since,
  until,
  timeIncrement,
}: GetAdInsightsInput): Promise<FacebookAdInsight[]> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`
  const fields = timeIncrement
    ? "ad_id,ad_name,account_currency,spend,impressions,clicks,date_start"
    : "ad_id,ad_name,account_currency,spend,impressions,clicks"

  return rescue(endpoint, async () => {
    const rows = await fetchAllPages<unknown>(endpoint, {
      level: "ad",
      fields,
      time_range: JSON.stringify({ since, until }),
      limit: String(ADS_PAGE_LIMIT),
      access_token: accessToken,
      ...(timeIncrement ? { time_increment: String(timeIncrement) } : {}),
    })

    return z
      .array(graphAdInsightRowSchema.pipe(facebookAdInsightSchema))
      .parse(rows)
  })
}

export type GetReportingInsightsInput = {
  accessToken: string
  adAccountId: string
  since: string
  until: string
  /** Row bound; the reader fetches at most `maxRows + 1` rows. */
  maxRows?: number
  /** Asked before every page request; true aborts the read with `GraphReadStoppedError`. */
  shouldStop?: () => Promise<boolean>
}

/** Every reporting read asks for these; `actions` must stay (README §9: without it Meta returns a wrong reach). */
const REPORTING_METRIC_FIELDS =
  "spend,impressions,reach,frequency,clicks,ctr,cpc,cpm,inline_link_clicks,inline_link_click_ctr,cost_per_inline_link_click,actions,action_values,purchase_roas"

/** The identity fields of each Meta `level` a reporting read asks for. */
const LEVEL_IDENTITY_FIELDS = {
  campaign: "campaign_id,campaign_name",
  adset: "campaign_id,campaign_name,adset_id,adset_name",
  ad: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name",
} as const

/**
 * Complete reporting read of one level over the whole range, no daily
 * breakdown: all pages up to the row bound. A level's reach and frequency are
 * Meta's own for that level, never a sum of its children.
 */
function getInsightsAtLevel<Row>(
  level: keyof typeof LEVEL_IDENTITY_FIELDS,
  schema: z.ZodType<Row, unknown>,
  {
    accessToken,
    adAccountId,
    since,
    until,
    maxRows = REPORTING_MAX_ROWS,
    shouldStop,
  }: GetReportingInsightsInput,
): Promise<BoundedPages<Row>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        level,
        fields: `${LEVEL_IDENTITY_FIELDS[level]},account_currency,${REPORTING_METRIC_FIELDS}`,
        time_range: JSON.stringify({ since, until }),
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
      },
      { maxRows, shouldStop },
    )
    return { data: z.array(schema).parse(data), truncated }
  })
}

/** Ad-level reporting read (`level=ad`). */
export const getCompleteAdInsights = (
  input: GetReportingInsightsInput,
): Promise<BoundedPages<FacebookReportingAdInsight>> =>
  getInsightsAtLevel("ad", facebookReportingAdInsightSchema, input)

/** Ad-set-level reporting read (`level=adset`). */
export const getAdSetInsights = (
  input: GetReportingInsightsInput,
): Promise<BoundedPages<FacebookReportingAdSetInsight>> =>
  getInsightsAtLevel("adset", facebookReportingAdSetInsightSchema, input)

/** Campaign-level reporting read (`level=campaign`). */
export const getCampaignInsights = (
  input: GetReportingInsightsInput,
): Promise<BoundedPages<FacebookReportingCampaignInsight>> =>
  getInsightsAtLevel("campaign", facebookReportingCampaignInsightSchema, input)

/** The audience dimensions a breakdown read is asked for, and the Graph `breakdowns` each one is. */
export const META_BREAKDOWNS_BY_DIMENSION = {
  age: "age",
  gender: "gender",
  country: "country",
  placement: "publisher_platform,platform_position",
  device: "device_platform",
} as const
export type MetaBreakdownDimension = keyof typeof META_BREAKDOWNS_BY_DIMENSION

/** The Graph `level` and `filtering` field of the object a breakdown read is about; absent = the whole ad account. */
const BREAKDOWN_OBJECT_BY_LEVEL = {
  campaign: { level: "campaign", field: "campaign.id" },
  adSet: { level: "adset", field: "adset.id" },
  ad: { level: "ad", field: "ad.id" },
} as const

export type GetBreakdownInsightsInput = Pick<
  GraphPagesBounds,
  "shouldStop" | "attempts"
> & {
  accessToken: string
  adAccountId: string
  /** First and last account-local day, `YYYY-MM-DD`, both included. */
  since: string
  until: string
  dimension: MetaBreakdownDimension
  object?: { level: keyof typeof BREAKDOWN_OBJECT_BY_LEVEL; id: string }
  maxRows: number
}

/**
 * One audience breakdown of the whole range (no `time_increment`): the rows of
 * the account, or of ONE campaign, ad set or ad (`filtering` by its id, so an
 * object of another account answers nothing). Reach is requested at the
 * object's own level and is never added across rows.
 */
export function getBreakdownInsights({
  accessToken,
  adAccountId,
  since,
  until,
  dimension,
  object,
  maxRows,
  shouldStop,
  attempts,
}: GetBreakdownInsightsInput): Promise<BoundedPages<FacebookBreakdownInsight>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`
  const target = object ? BREAKDOWN_OBJECT_BY_LEVEL[object.level] : null

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        level: target?.level ?? "account",
        breakdowns: META_BREAKDOWNS_BY_DIMENSION[dimension],
        // The breakdown values are not fields: Meta adds them to every row by itself.
        fields: "account_currency,spend,impressions,reach,clicks,actions",
        time_range: JSON.stringify({ since, until }),
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
        ...(target && object
          ? {
              filtering: JSON.stringify([
                { field: target.field, operator: "IN", value: [object.id] },
              ]),
            }
          : {}),
      },
      { maxRows, shouldStop, ...(attempts ? { attempts } : {}) },
    )
    return {
      data: z.array(facebookBreakdownInsightSchema).parse(data),
      truncated,
    }
  })
}

/** Row bound of ONE sync read (a chunk of days at ad level, 24 rows per ad and day when hourly): beyond it the chunk is too large, not partial. */
export const SYNC_INSIGHTS_MAX_ROWS = 60_000

/** The breakdown that splits a day into the advertiser's local hours (docs only, not checked on a real account). */
const HOURLY_BREAKDOWN = "hourly_stats_aggregated_by_advertiser_time_zone"

export type GetSyncAdInsightsInput = Pick<
  GraphPagesBounds,
  "shouldStop" | "attempts"
> & {
  accessToken: string
  adAccountId: string
  /** First and last account-local day, `YYYY-MM-DD`, both included. */
  since: string
  until: string
  grain: "daily" | "hourly"
}

/**
 * The sync's ad-level read: one row per ad and day (`time_increment=1`), or per
 * ad, day and local hour. `truncated` means more than `SYNC_INSIGHTS_MAX_ROWS`
 * rows exist: the rows returned are not the whole window.
 */
export function getSyncAdInsights({
  accessToken,
  adAccountId,
  since,
  until,
  grain,
  shouldStop,
  attempts,
}: GetSyncAdInsightsInput): Promise<BoundedPages<FacebookSyncInsightRow>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        level: "ad",
        fields: `ad_id,date_start,${REPORTING_METRIC_FIELDS}`,
        time_range: JSON.stringify({ since, until }),
        time_increment: "1",
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
        ...(grain === "hourly" ? { breakdowns: HOURLY_BREAKDOWN } : {}),
      },
      {
        maxRows: SYNC_INSIGHTS_MAX_ROWS,
        shouldStop,
        ...(attempts ? { attempts } : {}),
      },
    )
    const rows = z.array(facebookSyncInsightRowSchema).parse(data)
    if (grain === "hourly" && rows.some((row) => row.localHour === null)) {
      throw new Error("Meta hourly insights sent a row without an hour label")
    }
    return { data: rows, truncated }
  })
}

export type GetAccountInsightsInput = GetReportingInsightsInput & {
  /** 1 = one row per day (adds `date_start`); omitted = one row for the whole range. */
  timeIncrement?: 1
}

/** Account-level insights (`level=account`) for a since/until range. */
export function getAccountInsights({
  accessToken,
  adAccountId,
  since,
  until,
  timeIncrement,
  maxRows = REPORTING_MAX_ROWS,
  shouldStop,
}: GetAccountInsightsInput): Promise<BoundedPages<FacebookAccountInsight>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        level: "account",
        fields: `account_currency,${REPORTING_METRIC_FIELDS}${timeIncrement ? ",date_start" : ""}`,
        time_range: JSON.stringify({ since, until }),
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
        ...(timeIncrement ? { time_increment: String(timeIncrement) } : {}),
      },
      { maxRows, shouldStop },
    )
    return {
      data: z.array(facebookAccountInsightSchema).parse(data),
      truncated,
    }
  })
}

// ---------------------------------------------------------------------------
// Messaging-ads Insights (CTM/CTID/CTWA box "Ads Insights" panel) — a
// SEPARATE read from `getAdInsights` above: different field set
// (actions/cost_per_action_type instead of ad_name), `date_preset` instead of
// a `since`/`until` range, and scoped by an explicit `ad.id IN [...]` filter
// (never `level=ad` over the whole account) so the box only ever sees the ads
// IT created. Always ONE Graph call for every requested ad id — never one
// call per ad.
// ---------------------------------------------------------------------------

const graphMessagingAdInsightRowSchema = z.object({
  ad_id: z.string().trim().min(1),
  account_currency: z.string().optional(),
  impressions: z.union([z.string(), z.number()]).optional(),
  reach: z.union([z.string(), z.number()]).optional(),
  spend: z.union([z.string(), z.number()]).optional(),
  clicks: z.union([z.string(), z.number()]).optional(),
  actions: z.array(graphInsightActionSchema).optional(),
  cost_per_action_type: z.array(graphInsightActionSchema).optional(),
})

/** Meta `date_preset` values this integration exposes a selector for — validated here so an unrecognized string never reaches Graph silently mistyped. */
export const MESSAGING_ADS_INSIGHTS_DATE_PRESETS = [
  "maximum",
  "last_30d",
  "last_7d",
] as const
export type MessagingAdsInsightsDatePreset =
  (typeof MESSAGING_ADS_INSIGHTS_DATE_PRESETS)[number]

const DEFAULT_INSIGHTS_DATE_PRESET: MessagingAdsInsightsDatePreset = "maximum"

export type GetMessagingAdsInsightsByAdIdsInput = {
  accessToken: string
  adAccountId: string
  adIds: string[]
  /**
   * Meta `date_preset` — defaults to `"maximum"` (all-time, matches the box
   * default). Typed as plain `string` here (not
   * `MessagingAdsInsightsDatePreset`) because this input flows in from the
   * `Handler` props (`GetMessagingAdsInsightsProps` in `../schemas.ts`, which
   * this module already imports FROM — `../schemas` -> `./apis/insights`
   * would be circular); the oRPC request schema (`apps/builder`) is the
   * actual enforcement point for the allowed-value enum, reusing
   * `MESSAGING_ADS_INSIGHTS_DATE_PRESETS` below.
   */
  datePreset?: string
}

const MESSAGING_ADS_INSIGHTS_FIELDS =
  "ad_id,account_currency,impressions,reach,spend,clicks,actions,cost_per_action_type"

/**
 * ONE Graph call for every requested ad's insights (`level=ad`, `ad.id IN
 * [...]` filtering) — never N+1 per ad. Returns `[]` without calling Graph
 * when `adIds` is empty (e.g. a box with no ads created on Meta yet).
 */
export function getMessagingAdsInsightsByAdIds({
  accessToken,
  adAccountId,
  adIds,
  datePreset = DEFAULT_INSIGHTS_DATE_PRESET,
}: GetMessagingAdsInsightsByAdIdsInput): Promise<MessagingAdInsight[]> {
  if (adIds.length === 0) {
    return Promise.resolve([])
  }
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/insights`

  return rescue(endpoint, async () => {
    const rows = await fetchAllPages<unknown>(endpoint, {
      level: "ad",
      fields: MESSAGING_ADS_INSIGHTS_FIELDS,
      date_preset: datePreset,
      filtering: JSON.stringify([
        { field: "ad.id", operator: "IN", value: adIds },
        {
          field: "ad.effective_status",
          operator: "IN",
          value: ALL_ADS_EFFECTIVE_STATUSES,
        },
      ]),
      limit: String(ADS_PAGE_LIMIT),
      access_token: accessToken,
    })

    const parsedRows = z.array(graphMessagingAdInsightRowSchema).parse(rows)
    return parsedRows.map(
      (row): MessagingAdInsight => ({
        adId: row.ad_id,
        currency: row.account_currency ?? null,
        impressions: toFiniteNumber(row.impressions),
        reach: toFiniteNumber(row.reach),
        spend: toFiniteNumber(row.spend),
        clicks: toFiniteNumber(row.clicks),
        conversations:
          findActionValue(
            row.actions,
            MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
          ) ?? 0,
        costPerConversation: findActionValue(
          row.cost_per_action_type,
          MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
        ),
      }),
    )
  })
}

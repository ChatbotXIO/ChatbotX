import {
  AuthType,
  type Context,
  customAuthSchema,
  type Handler,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import { META_REPORTING_ACTION_TYPES } from "./constants"
import {
  MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
  type META_STATUS,
} from "./messaging-ads/constants"
import type {
  CreatePartnershipAdCreativeInput,
  CreatePartnershipAdSetInput,
  ListPartnershipContentInput,
  PartnershipContentPage,
} from "./messaging-ads/partnership-types"
import type {
  AdAccountDetails,
  AdVideoStatus,
  CreateAdCreativeInput,
  CreateAdInput,
  CreateAdSetInput,
  CreateCampaignInput,
  MessagingAdInsight,
  MetaAd,
  MetaAdCreative,
  MetaAdSet,
  MetaCampaign,
  UploadAdImageInput,
  UploadAdVideoInput,
} from "./messaging-ads/types"

type MetaStatusValue = (typeof META_STATUS)[keyof typeof META_STATUS]

export type FacebookAdsConfig = {
  clientId: string
  clientSecret: string
}

export const facebookAdsAuthSchema = customAuthSchema.extend({
  authType: z.literal(AuthType.custom),
  accessToken: z.string().trim().min(1),
  /** ISO timestamp derived from Facebook's `expires_in` at connect time. */
  expiresAt: z.string().trim().optional(),
  /** Legacy: stored by older connects, parsed for compatibility, never read - the Ads API version is `DEFAULT_API_VERSION`. */
  version: z.string().trim().optional(),
})
export type FacebookAdsAuthValue = z.infer<typeof facebookAdsAuthSchema>

export const facebookAdAccountSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
})
export type FacebookAdAccount = z.infer<typeof facebookAdAccountSchema>

export const facebookCustomAudienceSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  subtype: z.string().optional(),
})
export type FacebookCustomAudience = z.infer<
  typeof facebookCustomAudienceSchema
>

/** Missing, empty or non-numeric Graph values count as 0 (legacy readers). */
export function toFiniteNumber(value: string | number | undefined): number {
  if (value === undefined || value === "") {
    return 0
  }
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const numericInsightField = z
  .union([z.string(), z.number()])
  .optional()
  .transform(toFiniteNumber)

/** Reporting counterpart: a missing value stays `null` instead of becoming 0. */
const nullableNumericInsightField = z
  .union([z.string(), z.number()])
  .optional()
  .transform((value) =>
    value === undefined || value === "" ? null : toFiniteNumber(value),
  )

export const graphInsightActionSchema = z.object({
  action_type: z.string(),
  value: z.union([z.string(), z.number()]),
})
export type GraphInsightAction = z.infer<typeof graphInsightActionSchema>

/** `value` for one `action_type` in an `actions[]`/`cost_per_action_type[]` array - `null` when Meta reports no such entry (never coerced to 0). */
export function findActionValue(
  actions: GraphInsightAction[] | undefined,
  actionType: string,
): number | null {
  const match = actions?.find((action) => action.action_type === actionType)
  return match === undefined ? null : toFiniteNumber(match.value)
}

export const facebookAdInsightSchema = z.object({
  ad_id: z.string(),
  ad_name: z.string().optional(),
  /** ISO currency of the owning ad account — `spend` is denominated in it. */
  account_currency: z.string().optional(),
  spend: numericInsightField,
  impressions: numericInsightField,
  clicks: numericInsightField,
  date_start: z.string().optional(),
})
export type FacebookAdInsight = z.infer<typeof facebookAdInsightSchema>

const reportingMetricsShape = {
  account_currency: z.string().optional(),
  spend: numericInsightField,
  impressions: numericInsightField,
  /** All clicks (Meta `clicks`); the link clicks are `linkClicks`. */
  clicks: numericInsightField,
  // Estimated unique reach and frequency: never summed; null when Meta omits them.
  reach: nullableNumericInsightField,
  frequency: nullableNumericInsightField,
  ctr: nullableNumericInsightField,
  cpc: nullableNumericInsightField,
  cpm: nullableNumericInsightField,
  inline_link_clicks: nullableNumericInsightField,
  inline_link_click_ctr: nullableNumericInsightField,
  cost_per_inline_link_click: nullableNumericInsightField,
  actions: z.array(graphInsightActionSchema).optional(),
  action_values: z.array(graphInsightActionSchema).optional(),
  purchase_roas: z.array(graphInsightActionSchema).optional(),
  date_start: z.string().optional(),
}

type RawReportingMetrics = z.output<z.ZodObject<typeof reportingMetricsShape>>

/**
 * The reporting row with Meta's arrays read into one number each: one
 * `action_type` per metric (never a sum of related types, so nothing is
 * counted twice), `null` when Meta sends no such entry.
 */
function toReportingMetrics<Row extends RawReportingMetrics>({
  actions,
  action_values,
  purchase_roas,
  inline_link_clicks,
  inline_link_click_ctr,
  cost_per_inline_link_click,
  ...row
}: Row) {
  return {
    ...row,
    linkClicks: inline_link_clicks,
    linkCtr: inline_link_click_ctr,
    linkCpc: cost_per_inline_link_click,
    conversationsStarted: findActionValue(
      actions,
      MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
    ),
    newMessagingConversations: findActionValue(
      actions,
      META_REPORTING_ACTION_TYPES.newMessagingConversations,
    ),
    leads: findActionValue(actions, META_REPORTING_ACTION_TYPES.leads),
    purchases: findActionValue(actions, META_REPORTING_ACTION_TYPES.purchases),
    purchaseValue: findActionValue(
      action_values,
      META_REPORTING_ACTION_TYPES.purchases,
    ),
    purchaseRoas: findActionValue(
      purchase_roas,
      META_REPORTING_ACTION_TYPES.purchases,
    ),
    comments: findActionValue(actions, META_REPORTING_ACTION_TYPES.comments),
  }
}

const campaignIdentityShape = {
  campaign_id: z.string().optional(),
  campaign_name: z.string().optional(),
}

const adSetIdentityShape = {
  ...campaignIdentityShape,
  adset_id: z.string().optional(),
  adset_name: z.string().optional(),
}

/** Raw Graph row of ad-level reporting insights, parsed into the reporting shape (a missing metric or action is null). */
export const facebookReportingAdInsightSchema = z
  .object({
    ...reportingMetricsShape,
    ...adSetIdentityShape,
    ad_id: z.string().trim().min(1),
    ad_name: z.string().optional(),
  })
  .transform(toReportingMetrics)
export type FacebookReportingAdInsight = z.infer<
  typeof facebookReportingAdInsightSchema
>

/** Campaign-level reporting insights (`level=campaign`): the campaign's own reach and frequency, never a sum of its ads. */
export const facebookReportingCampaignInsightSchema = z
  .object({
    ...reportingMetricsShape,
    ...campaignIdentityShape,
    campaign_id: z.string().trim().min(1),
  })
  .transform(toReportingMetrics)
export type FacebookReportingCampaignInsight = z.infer<
  typeof facebookReportingCampaignInsightSchema
>

/** Ad-set-level reporting insights (`level=adset`). */
export const facebookReportingAdSetInsightSchema = z
  .object({
    ...reportingMetricsShape,
    ...adSetIdentityShape,
    adset_id: z.string().trim().min(1),
  })
  .transform(toReportingMetrics)
export type FacebookReportingAdSetInsight = z.infer<
  typeof facebookReportingAdSetInsightSchema
>

const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/

/**
 * A number Meta sent as an exact decimal, kept as the text it came in (money
 * and fractions never go through a float); `null` when it is not sent. Text
 * that is not a plain decimal is a malformed answer, not a value.
 */
function toDecimalText(value: string | number | undefined): string | null {
  if (value === undefined || value === "") {
    return null
  }
  const text = String(value)
  if (!DECIMAL_TEXT.test(text)) {
    throw new Error("Meta insights sent a number that is not a plain decimal")
  }
  return text
}

/** Decimal counterpart of `findActionValue`: the exact text of one `action_type`, `null` when Meta sends no such entry. */
function findActionDecimal(
  actions: GraphInsightAction[] | undefined,
  actionType: string,
): string | null {
  return toDecimalText(
    actions?.find((action) => action.action_type === actionType)?.value,
  )
}

const insightNumberField = z.union([z.string(), z.number()]).optional()

/** `00:00:00 - 00:59:59` is hour 0: the label of `hourly_stats_aggregated_by_advertiser_time_zone` (docs only, not checked on a real account). */
const HOURLY_LABEL = /^(\d{2}):00:00 - \1:59:59$/

function toLocalHour(label: string | undefined): number | null {
  const hour =
    label === undefined ? Number.NaN : Number(HOURLY_LABEL.exec(label)?.[1])
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null
}

/**
 * A row of the sync's ad-level insights read (`time_increment=1`, optionally
 * the hourly breakdown). Unlike the reporting rows, nothing Meta did not send
 * becomes 0: it stays `null`, and spend, fractions and values stay exact text.
 */
export const facebookSyncInsightRowSchema = z
  .object({
    ad_id: z.string().trim().min(1),
    date_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    hourly_stats_aggregated_by_advertiser_time_zone: z.string().optional(),
    spend: insightNumberField,
    impressions: nullableNumericInsightField,
    clicks: nullableNumericInsightField,
    inline_link_clicks: nullableNumericInsightField,
    reach: nullableNumericInsightField,
    frequency: insightNumberField,
    actions: z.array(graphInsightActionSchema).optional(),
    action_values: z.array(graphInsightActionSchema).optional(),
  })
  .transform((row) => ({
    adId: row.ad_id,
    localDate: row.date_start,
    localHour: toLocalHour(row.hourly_stats_aggregated_by_advertiser_time_zone),
    spend: toDecimalText(row.spend),
    impressions: row.impressions,
    clicksAll: row.clicks,
    linkClicks: row.inline_link_clicks,
    reach: row.reach,
    frequency: toDecimalText(row.frequency),
    conversationsStarted: findActionDecimal(
      row.actions,
      MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
    ),
    newMessagingConversations: findActionDecimal(
      row.actions,
      META_REPORTING_ACTION_TYPES.newMessagingConversations,
    ),
    leads: findActionDecimal(row.actions, META_REPORTING_ACTION_TYPES.leads),
    purchases: findActionDecimal(
      row.actions,
      META_REPORTING_ACTION_TYPES.purchases,
    ),
    purchaseValue: findActionDecimal(
      row.action_values,
      META_REPORTING_ACTION_TYPES.purchases,
    ),
    comments: findActionDecimal(
      row.actions,
      META_REPORTING_ACTION_TYPES.comments,
    ),
  }))
export type FacebookSyncInsightRow = z.infer<
  typeof facebookSyncInsightRowSchema
>

/**
 * A row of an audience-breakdown read (`breakdowns=...`): the breakdown
 * value(s) Meta names the row by, then the metrics. Nothing Meta did not send
 * becomes 0 (`null`); spend stays exact text. Reach is Meta's unique count of
 * the row, never added to another row's.
 */
export const facebookBreakdownInsightSchema = z
  .object({
    account_currency: z.string().optional(),
    age: z.string().optional(),
    gender: z.string().optional(),
    country: z.string().optional(),
    publisher_platform: z.string().optional(),
    platform_position: z.string().optional(),
    device_platform: z.string().optional(),
    spend: insightNumberField,
    impressions: nullableNumericInsightField,
    reach: nullableNumericInsightField,
    clicks: nullableNumericInsightField,
    actions: z.array(graphInsightActionSchema).optional(),
  })
  .transform((row) => ({
    currency: row.account_currency ?? null,
    age: row.age ?? null,
    gender: row.gender ?? null,
    country: row.country ?? null,
    publisherPlatform: row.publisher_platform ?? null,
    platformPosition: row.platform_position ?? null,
    devicePlatform: row.device_platform ?? null,
    spend: toDecimalText(row.spend),
    impressions: row.impressions,
    reach: row.reach,
    clicks: row.clicks,
    conversationsStarted: findActionValue(
      row.actions,
      MESSAGING_CONVERSATION_STARTED_ACTION_TYPE,
    ),
    leads: findActionValue(row.actions, META_REPORTING_ACTION_TYPES.leads),
    purchases: findActionValue(
      row.actions,
      META_REPORTING_ACTION_TYPES.purchases,
    ),
  }))
export type FacebookBreakdownInsight = z.infer<
  typeof facebookBreakdownInsightSchema
>

export const facebookAccountInsightSchema = z
  .object(reportingMetricsShape)
  .transform(toReportingMetrics)
export type FacebookAccountInsight = z.infer<
  typeof facebookAccountInsightSchema
>

export const customAudienceOperations = z.enum(["add", "remove"])
export type CustomAudienceOperation = z.infer<typeof customAudienceOperations>

/** Contact identity used to match the subscriber on Facebook's side. */
export type AudienceContact = {
  email?: string | null
  phoneNumber?: string | null
  firstName?: string | null
  lastName?: string | null
  country?: string | null
}

export type SyncAudienceUserProps = {
  customAudienceId: string
  operation: CustomAudienceOperation
  /** Messenger page-scoped user id — required for normal (PAGEUID) audiences. */
  psid?: string | null
  /** Facebook page id the PSID belongs to. */
  pageId?: string | null
  contact: AudienceContact
  /**
   * Workspace-level ISO-2 country used as the phone-parsing region when the
   * contact has no usable country of its own (workspace `targetCountry`).
   */
  fallbackCountry?: string | null
}

export type GetAdInsightsProps = {
  adAccountId: string
  since: string
  until: string
  /** When set to 1, requests daily-broken-down rows (adds `date_start`). */
  timeIncrement?: 1
}

/** Props for the messaging-ads box "Ads Insights" panel read — see `getMessagingAdsInsightsByAdIds` (`apis/insights.ts`). */
export type GetMessagingAdsInsightsProps = {
  adAccountId: string
  adIds: string[]
  datePreset?: string
}

export type CreateCustomAudienceProps = {
  adAccountId: string
  name: string
  description?: string | null
}

export type BulkSyncHashedAudienceUsersProps = {
  customAudienceId: string
  operation: CustomAudienceOperation
  contacts: AudienceContact[]
  fallbackCountry?: string | null
}

export type FacebookAdsActions = {
  getAdAccounts: Handler<
    { ctx: Context<FacebookAdsAuthValue> },
    FacebookAdAccount[]
  >
  getCustomAudiences: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: { adAccountId: string } },
    FacebookCustomAudience[]
  >
  getAdInsights: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: GetAdInsightsProps },
    FacebookAdInsight[]
  >
  createCustomAudience: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: CreateCustomAudienceProps },
    { id: string }
  >
  bulkSyncHashedAudienceUsers: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: BulkSyncHashedAudienceUsersProps
    },
    { received: number; batches: number }
  >
  syncAudienceUser: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: SyncAudienceUserProps },
    void
  >

  // --- Messaging ads (CTM/CTID/CTWA) — out/plan/ctm-ctid-ads-manager.md ----
  getAdAccountDetails: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: { adAccountId: string } },
    AdAccountDetails
  >
  createMessagingCampaign: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreateCampaignInput, "accessToken">
    },
    MetaCampaign
  >
  updateMessagingCampaignStatus: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: { campaignId: string; status: MetaStatusValue }
    },
    void
  >
  createMessagingAdSet: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreateAdSetInput, "accessToken">
    },
    MetaAdSet
  >
  updateMessagingAdSetStatus: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: { adSetId: string; status: MetaStatusValue }
    },
    void
  >
  createMessagingAdCreative: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreateAdCreativeInput, "accessToken">
    },
    MetaAdCreative
  >
  listGrantedPermissions: Handler<
    { ctx: Context<FacebookAdsAuthValue> },
    string[]
  >
  getAdAccountBusinessId: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: { adAccountId: string } },
    string | null
  >
  listPartnershipContent: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<ListPartnershipContentInput, "accessToken">
    },
    PartnershipContentPage
  >
  createPartnershipAdSet: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreatePartnershipAdSetInput, "accessToken">
    },
    MetaAdSet
  >
  createPartnershipAdCreative: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreatePartnershipAdCreativeInput, "accessToken">
    },
    MetaAdCreative
  >
  createMessagingAd: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<CreateAdInput, "accessToken">
    },
    MetaAd
  >
  updateMessagingAdStatus: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: { adId: string; status: MetaStatusValue }
    },
    void
  >
  listMessagingAdsByIds: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: { adAccountId: string; adIds: string[] }
    },
    MetaAd[]
  >
  /** Ads Insights — a SEPARATE read from `listMessagingAdsByIds`, never joined into it (keeps the ads LIST fast). See `GetMessagingAdsInsightsProps`. */
  getMessagingAdsInsights: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: GetMessagingAdsInsightsProps },
    MessagingAdInsight[]
  >
  uploadMessagingAdImage: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<UploadAdImageInput, "accessToken">
    },
    { imageHash: string }
  >
  uploadMessagingAdVideo: Handler<
    {
      ctx: Context<FacebookAdsAuthValue>
      props: Omit<UploadAdVideoInput, "accessToken">
    },
    { videoId: string }
  >
  getMessagingAdVideoStatus: Handler<
    { ctx: Context<FacebookAdsAuthValue>; props: { videoId: string } },
    AdVideoStatus
  >
}

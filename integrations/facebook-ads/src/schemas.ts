import {
  AuthType,
  type Context,
  customAuthSchema,
  type Handler,
} from "@chatbotx.io/sdk"
import { z } from "zod"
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
  clicks: numericInsightField,
  // Estimated unique reach: never summed; null when Meta omits it.
  reach: nullableNumericInsightField,
  ctr: nullableNumericInsightField,
  cpc: nullableNumericInsightField,
  cpm: nullableNumericInsightField,
  date_start: z.string().optional(),
}

function conversationsStarted(
  actions: GraphInsightAction[] | undefined,
): number | null {
  return findActionValue(actions, MESSAGING_CONVERSATION_STARTED_ACTION_TYPE)
}

/** Raw Graph row of ad-level reporting insights, parsed into the reporting shape (`reach` / `conversationsStarted` are null when absent). */
export const facebookReportingAdInsightSchema = z
  .object({
    ...reportingMetricsShape,
    ad_id: z.string().trim().min(1),
    ad_name: z.string().optional(),
    campaign_id: z.string().optional(),
    campaign_name: z.string().optional(),
    adset_id: z.string().optional(),
    adset_name: z.string().optional(),
    actions: z.array(graphInsightActionSchema).optional(),
  })
  .transform(({ actions, ...row }) => ({
    ...row,
    conversationsStarted: conversationsStarted(actions),
  }))
export type FacebookReportingAdInsight = z.infer<
  typeof facebookReportingAdInsightSchema
>

export const facebookAccountInsightSchema = z
  .object({
    ...reportingMetricsShape,
    actions: z.array(graphInsightActionSchema).optional(),
  })
  .transform(({ actions, ...row }) => ({
    ...row,
    conversationsStarted: conversationsStarted(actions),
  }))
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

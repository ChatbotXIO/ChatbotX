import { z } from "zod"
import { getJson } from "../transport"
import { TIKTOK_FILTER_MAX_IDS, TIKTOK_PAGE_SIZE } from "./reporting"

/**
 * The advertiser's campaigns, ad groups and ads as TikTok lists them (v1.3),
 * one page per call: names, budgets, own switches, and how a clicked creative
 * id maps to the ad the seller sees.
 *
 * Sources (read 2026-12-24):
 * - Get campaigns: https://business-api.tiktok.com/portal/docs/get-campaigns/v1.3
 * - Get ad groups: https://business-api.tiktok.com/portal/docs/get-ad-groups/v1.3
 * - Get ads: https://business-api.tiktok.com/portal/docs/get-ads/v1.3
 * - Upgraded Smart+ FAQ (`ad_id` is a creative, `smart_plus_ad_id` its ad):
 *   https://business-api.tiktok.com/portal/docs/upgraded-smart-plus-campaigns-faqs/v1.3
 * - Get Upgraded Smart+ ads (the ad's own name and `operation_status`):
 *   https://business-api.tiktok.com/portal/docs/get-upgraded-smart-ads/v1.3
 * Docs only, not checked on a real account. `/ad/get/` and the synchronous
 * report leave GMV Max ads out (Get ads, `data` note; Supported filters note).
 */

/** `budget_mode` values (Get campaigns): unlimited, lifetime, daily, dynamic daily. */
export type TiktokBudgetMode =
  | "BUDGET_MODE_INFINITE"
  | "BUDGET_MODE_TOTAL"
  | "BUDGET_MODE_DAY"
  | "BUDGET_MODE_DYNAMIC_DAILY_BUDGET"

export type TiktokBudget = { mode: string; amount: number }

export type TiktokCampaign = {
  id: string
  name: string | null
  /** `operation_status`: `ENABLE` / `DISABLE` (the campaign's own switch). */
  operationStatus: string | null
  /**
   * `secondary_status` (`CAMPAIGN_STATUS_*`, `ADGROUP_STATUS_*`): where
   * TikTok reports deletion, since `STATUS_ALL` lists deleted objects. Docs
   * only, not checked on a real account.
   */
  secondaryStatus: string | null
  /** `campaign_automation_type`: `MANUAL`, `SMART_PLUS` (legacy) or `UPGRADED_SMART_PLUS`. Not the objective. */
  automationType: string | null
  /** `objective_type` (Get campaigns v1.3: Enumeration - Advertising Objectives). Campaigns only. */
  objectiveType: string | null
  budget: TiktokBudget | null
}

export type TiktokAdGroup = Omit<TiktokCampaign, "objectiveType"> & {
  campaignId: string | null
}

/**
 * An ad as `/ad/get/` lists it without the `ad_ids_v2` filter: a Manual or
 * Smart+ ad, or one creative of an Upgraded Smart+ ad (`adId` the creative,
 * `smartPlusAdId` its ad).
 */
export type TiktokAd = {
  adId: string
  /** `ad_id_v2` (Manual and Smart+ ads). */
  adIdV2: string | null
  /** `smart_plus_ad_id`: only on a creative (`UPGRADED_SMART_PLUS_CREATIVE`). */
  smartPlusAdId: string | null
  name: string | null
  campaignId: string | null
  adGroupId: string | null
  automationType: string | null
  operationStatus: string | null
  /** `secondary_status` (`AD_STATUS_*`); see {@link TiktokCampaign.secondaryStatus}. */
  secondaryStatus: string | null
}

const textOf = (value: string | null | undefined): string | null =>
  value ? value : null

const listSchema = <T extends z.ZodType>(entry: T) =>
  z.object({
    list: z.array(entry).default([]),
    page_info: z.object({ page: z.number(), total_page: z.number() }),
  })

export type TiktokListPage<T> = { items: T[]; totalPage: number }

const budgetOf = (
  mode: string | null | undefined,
  amount: number | null | undefined,
): TiktokBudget | null =>
  mode && typeof amount === "number" ? { mode, amount } : null

const campaignSchema = z.object({
  campaign_id: z.string(),
  campaign_name: z.string().nullish(),
  operation_status: z.string().nullish(),
  secondary_status: z.string().nullish(),
  campaign_automation_type: z.string().nullish(),
  objective_type: z.string().nullish(),
  budget_mode: z.string().nullish(),
  budget: z.number().nullish(),
})

/**
 * `GET /campaign/get/`: one page of the advertiser's campaigns, deleted ones
 * too (`primary_status` `STATUS_ALL`, the enum Get ad groups documents; the
 * SDK's `FilteringCampaignGet` lists the field with no default). Deleted
 * campaigns still carry reported spend, and the >20,000-ad re-read filters by
 * these ids. Docs only, not checked on a real account.
 */
export async function listCampaignsPage(
  accessToken: string,
  advertiserId: string,
  page: number,
): Promise<TiktokListPage<TiktokCampaign>> {
  const { data } = await getJson({
    endpoint: "campaign/get",
    accessToken,
    query: {
      advertiser_id: advertiserId,
      fields: [
        "campaign_id",
        "campaign_name",
        "operation_status",
        "secondary_status",
        "campaign_automation_type",
        "objective_type",
        "budget_mode",
        "budget",
      ],
      filtering: { primary_status: "STATUS_ALL" },
      page,
      page_size: TIKTOK_PAGE_SIZE,
    },
    dataSchema: listSchema(campaignSchema),
  })
  return {
    items: data.list.map((entry) => ({
      id: entry.campaign_id,
      name: textOf(entry.campaign_name),
      operationStatus: textOf(entry.operation_status),
      secondaryStatus: textOf(entry.secondary_status),
      automationType: textOf(entry.campaign_automation_type),
      objectiveType: textOf(entry.objective_type),
      budget: budgetOf(entry.budget_mode, entry.budget),
    })),
    totalPage: data.page_info.total_page,
  }
}

const adGroupSchema = z.object({
  adgroup_id: z.string(),
  adgroup_name: z.string().nullish(),
  campaign_id: z.string().nullish(),
  operation_status: z.string().nullish(),
  secondary_status: z.string().nullish(),
  campaign_automation_type: z.string().nullish(),
  budget_mode: z.string().nullish(),
  budget: z.number().nullish(),
})

/**
 * `GET /adgroup/get/`: one page of the advertiser's ad groups, deleted ones
 * too (`primary_status` `STATUS_ALL`; the default leaves them out).
 */
export async function listAdGroupsPage(
  accessToken: string,
  advertiserId: string,
  page: number,
): Promise<TiktokListPage<TiktokAdGroup>> {
  const { data } = await getJson({
    endpoint: "adgroup/get",
    accessToken,
    query: {
      advertiser_id: advertiserId,
      fields: [
        "adgroup_id",
        "adgroup_name",
        "campaign_id",
        "operation_status",
        "secondary_status",
        "campaign_automation_type",
        "budget_mode",
        "budget",
      ],
      filtering: { primary_status: "STATUS_ALL" },
      page,
      page_size: TIKTOK_PAGE_SIZE,
    },
    dataSchema: listSchema(adGroupSchema),
  })
  return {
    items: data.list.map((entry) => ({
      id: entry.adgroup_id,
      name: textOf(entry.adgroup_name),
      campaignId: textOf(entry.campaign_id),
      operationStatus: textOf(entry.operation_status),
      secondaryStatus: textOf(entry.secondary_status),
      automationType: textOf(entry.campaign_automation_type),
      budget: budgetOf(entry.budget_mode, entry.budget),
    })),
    totalPage: data.page_info.total_page,
  }
}

const adSchema = z.object({
  ad_id: z.string(),
  ad_id_v2: z.string().nullish(),
  smart_plus_ad_id: z.string().nullish(),
  ad_name: z.string().nullish(),
  campaign_id: z.string().nullish(),
  adgroup_id: z.string().nullish(),
  campaign_automation_type: z.string().nullish(),
  operation_status: z.string().nullish(),
  secondary_status: z.string().nullish(),
})

/**
 * `GET /ad/get/`: one page of the advertiser's ads (Upgraded Smart+: one entry
 * per creative), deleted ones too: the SDK's `FilteringAdGet` defaults
 * `primary_status` to `STATUS_NOT_DELETE`, so a deleted creative would lose its
 * creative -> ad mapping and report as a separate row. Docs only, not checked
 * on a real account.
 */
export async function listAdsPage(
  accessToken: string,
  advertiserId: string,
  page: number,
): Promise<TiktokListPage<TiktokAd>> {
  const { data } = await getJson({
    endpoint: "ad/get",
    accessToken,
    query: {
      advertiser_id: advertiserId,
      fields: [
        "ad_id",
        "ad_id_v2",
        "smart_plus_ad_id",
        "ad_name",
        "campaign_id",
        "adgroup_id",
        "campaign_automation_type",
        "operation_status",
        "secondary_status",
      ],
      filtering: { primary_status: "STATUS_ALL" },
      page,
      page_size: TIKTOK_PAGE_SIZE,
    },
    dataSchema: listSchema(adSchema),
  })
  return {
    items: data.list.map((entry) => ({
      adId: entry.ad_id,
      adIdV2: textOf(entry.ad_id_v2),
      smartPlusAdId: textOf(entry.smart_plus_ad_id),
      name: textOf(entry.ad_name),
      campaignId: textOf(entry.campaign_id),
      adGroupId: textOf(entry.adgroup_id),
      automationType: textOf(entry.campaign_automation_type),
      operationStatus: textOf(entry.operation_status),
      secondaryStatus: textOf(entry.secondary_status),
    })),
    totalPage: data.page_info.total_page,
  }
}

const smartPlusAdSchema = z.object({
  smart_plus_ad_id: z.string(),
  ad_name: z.string().nullish(),
  operation_status: z.string().nullish(),
  secondary_status: z.string().nullish(),
})

/**
 * `GET /smart_plus/ad/get/` with `filtering.smart_plus_ad_ids` (at most 100):
 * the name and own switch of Upgraded Smart+ ads themselves, in the same call
 * (Get Upgraded Smart+ ads: `ad_name`, `operation_status`). Without it
 * `/ad/get/` returns the creatives' names and statuses (Upgraded Smart+ FAQ
 * Q1), which are not the ad's. Docs only, not checked on a real account.
 */
export async function listSmartPlusAdsByIds(
  accessToken: string,
  advertiserId: string,
  smartPlusAdIds: readonly string[],
): Promise<
  {
    smartPlusAdId: string
    name: string | null
    operationStatus: string | null
    secondaryStatus: string | null
  }[]
> {
  if (smartPlusAdIds.length > TIKTOK_FILTER_MAX_IDS) {
    throw new RangeError(`at most ${TIKTOK_FILTER_MAX_IDS} ad ids`)
  }
  const { data } = await getJson({
    endpoint: "smart_plus/ad/get",
    accessToken,
    query: {
      advertiser_id: advertiserId,
      fields: ["ad_name", "operation_status", "secondary_status"],
      filtering: {
        smart_plus_ad_ids: smartPlusAdIds,
        primary_status: "STATUS_ALL",
      },
      page: 1,
      page_size: TIKTOK_FILTER_MAX_IDS,
    },
    dataSchema: listSchema(smartPlusAdSchema),
  })
  return data.list.map((entry) => ({
    smartPlusAdId: entry.smart_plus_ad_id,
    name: textOf(entry.ad_name),
    operationStatus: textOf(entry.operation_status),
    secondaryStatus: textOf(entry.secondary_status),
  }))
}

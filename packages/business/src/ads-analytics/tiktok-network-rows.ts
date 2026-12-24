import type {
  TiktokAd,
  TiktokAdGroup,
  TiktokBudget,
  TiktokCampaign,
  TiktokReportMetrics,
  TiktokReportRow,
} from "@chatbotx.io/integration-tiktok-ads"
import {
  deliveryRatiosOf,
  networkMetricsOf,
  sumReported,
} from "./ad-performance-report-rows"
import type {
  AdsBudget,
  AdsLevel,
  ConversionMetrics,
  NetworkMetrics,
} from "./ad-performance-report-schema"
import type { CampaignStatus } from "./campaign-performance-report-schema"
import { enumerateDateKeys } from "./date-range"
import type { AdsNetworkRow } from "./network-adapter"

/**
 * Pure mapping of TikTok Marketing API v1.3 answers
 * (`integrations/tiktok-ads` `apis/reporting.ts`, `apis/entities.ts`) to the
 * adapter's rows: report windows, the creative → ad mapping of Upgraded
 * Smart+ ads, budgets and switches. Every rule here rests on TikTok's docs
 * only, not checked on a real account.
 */

/** TikTok calls our "ad set" an ad group. */
export const TIKTOK_LEVEL_OF = {
  campaign: "campaign",
  adSet: "adGroup",
  ad: "ad",
} as const satisfies Record<AdsLevel, "campaign" | "adGroup" | "ad">

/**
 * The windows one range is read in: at most `maxDays` days each, both ends
 * included (365 without the day dimension, 30 with it: Run a synchronous
 * report v1.3, `start_date`). Our longest range is 366 days, so it is read in
 * two windows and reach (people, never added up) is "-".
 */
export function reportWindowsOf(
  from: string,
  to: string,
  maxDays: number,
): { startDate: string; endDate: string }[] {
  const days = enumerateDateKeys(from, to)
  const windows: { startDate: string; endDate: string }[] = []
  for (let start = 0; start < days.length; start += maxDays) {
    const slice = days.slice(start, start + maxDays)
    const first = slice[0]
    const last = slice.at(-1)
    if (first && last) {
      windows.push({ startDate: first, endDate: last })
    }
  }
  return windows
}

/**
 * The ad the seller sees for an `/ad/get/` entry: an Upgraded Smart+ creative
 * belongs to its `smart_plus_ad_id`; Manual and Smart+ ads are their own
 * `ad_id_v2` (Get ads v1.3; Upgraded Smart+ FAQ).
 */
export const canonicalAdIdOf = (ad: TiktokAd): string =>
  ad.smartPlusAdId ?? ad.adIdV2 ?? ad.adId

/** A level row's numbers summed over its parts (report windows, or the creatives of one ad). */
export type TiktokSummedRow = Omit<TiktokReportRow, "metrics"> & {
  metrics: TiktokReportMetrics
  /** How many report rows were added up: reach is kept only for one. */
  parts: number
}

/** Adds up report metrics; reach only survives a single part (people are never added up). */
export function sumTiktokMetrics(
  parts: readonly TiktokReportMetrics[],
): TiktokReportMetrics {
  const total = (pick: (part: TiktokReportMetrics) => number) =>
    parts.reduce((sum, part) => sum + pick(part), 0)
  const reported = (pick: (part: TiktokReportMetrics) => number | null) =>
    sumReported(parts.map(pick))
  return {
    spend: total((part) => part.spend),
    impressions: total((part) => part.impressions),
    clicks: total((part) => part.clicks),
    reach: parts.length === 1 ? (parts[0]?.reach ?? null) : null,
    websitePurchases: reported((part) => part.websitePurchases),
    websitePurchaseValue: reported((part) => part.websitePurchaseValue),
    comments: reported((part) => part.comments),
    directMessageConversations: reported(
      (part) => part.directMessageConversations,
    ),
    messagingAppConversations: reported(
      (part) => part.messagingAppConversations,
    ),
  }
}

/**
 * The rows of several reads keyed by `keyOf` and added up: the windows of a
 * long range, or the creatives of one Upgraded Smart+ ad (`keyOf` maps a
 * creative's `ad_id` to its ad).
 */
export function sumReportRows(
  rows: readonly (TiktokReportRow & { parts?: number })[],
  keyOf: (row: TiktokReportRow) => string,
): TiktokSummedRow[] {
  const groups = new Map<string, (TiktokReportRow & { parts?: number })[]>()
  for (const row of rows) {
    const key = keyOf(row)
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups.entries()].map(([id, group]) => {
    const [first] = group as [TiktokReportRow, ...TiktokReportRow[]]
    const parts = group.reduce((sum, row) => sum + (row.parts ?? 1), 0)
    const metrics = sumTiktokMetrics(group.map((row) => row.metrics))
    return {
      ...first,
      id,
      metrics: { ...metrics, reach: parts === 1 ? first.metrics.reach : null },
      parts,
    }
  })
}

/**
 * The shared metrics of a TikTok row. No row is no delivery (0 cost, the rest
 * null). `clicks` are TikTok's destination clicks ("Clicks (destination)"),
 * the ratios come from the sums as in every report, purchases are website
 * purchases only (`complete_payment`; Shop and app purchases are separate
 * TikTok numbers that may not be added: api-map §1).
 */
export function tiktokNetworkMetricsOf(
  metrics: TiktokReportMetrics | undefined,
): NetworkMetrics {
  if (!metrics) {
    return networkMetricsOf(undefined)
  }
  const { spend, impressions, clicks } = metrics
  const purchaseValue = metrics.websitePurchaseValue
  return {
    ...networkMetricsOf(undefined),
    spend,
    impressions,
    clicks,
    ...deliveryRatiosOf({ spend, impressions, clicks }),
    reach: metrics.reach,
    purchases: metrics.websitePurchases,
    purchaseValue,
    purchaseRoas:
      purchaseValue !== null && spend > 0 ? purchaseValue / spend : null,
    comments: metrics.comments,
  }
}

const STATUS_BY_OPERATION_STATUS: Readonly<Record<string, CampaignStatus>> = {
  ENABLE: "active",
  DISABLE: "paused",
  DELETE: "deleted",
}

/** Our row status of a TikTok `operation_status` (its own switch, or `DELETE` for a deleted object; delivery status is not read). */
export const tiktokStatusOf = (status: string | null): CampaignStatus =>
  (status !== null && STATUS_BY_OPERATION_STATUS[status]) || "unknown"

/**
 * Whether TikTok lists the object as deleted. `STATUS_ALL` returns deleted
 * objects, and the switch alone does not say so: the secondary status does
 * (`CAMPAIGN_STATUS_DELETE`, `ADGROUP_STATUS_DELETE`, `AD_STATUS_DELETE`, and
 * the `*_CAMPAIGN_DELETE` / `*_ADGROUP_DELETE` forms of an object inside a
 * deleted parent), as does an `operation_status` of `DELETE` (the status
 * endpoints' enum). From TikTok's docs only, not checked on a real account.
 */
/**
 * The deleted `secondary_status` values, exact: TikTok's official SDK
 * (tiktok-business-api-sdk `yml_files/smart_plus_*_get.yml`) lists the object's
 * own delete and its deleted-parent variants. A suffix match would also catch
 * the `*_NOT_DELETE` filter words. Docs only, not checked on a real account.
 */
const TIKTOK_DELETED_SECONDARY_STATUSES: ReadonlySet<string> = new Set([
  "CAMPAIGN_STATUS_DELETE",
  "ADGROUP_STATUS_DELETE",
  "ADGROUP_STATUS_CAMPAIGN_DELETE",
  "AD_STATUS_DELETE",
  "AD_STATUS_ADGROUP_DELETE",
  "AD_STATUS_CAMPAIGN_DELETE",
  // The unprefixed `STATUS_DELETE` is a documented secondary status of campaigns and ad groups.
  "STATUS_DELETE",
])

export const isTiktokDeleted = (entry: {
  operationStatus: string | null
  secondaryStatus: string | null
}): boolean =>
  entry.operationStatus === "DELETE" ||
  (entry.secondaryStatus !== null &&
    TIKTOK_DELETED_SECONDARY_STATUSES.has(entry.secondaryStatus))

/** The switch of a listed object, `DELETE` (the status endpoints' word) once it is deleted. */
export const ownStatusOf = (entry: {
  operationStatus: string | null
  secondaryStatus: string | null
}): string | null => (isTiktokDeleted(entry) ? "DELETE" : entry.operationStatus)

const BUDGET_PERIOD_BY_MODE: Readonly<
  Record<string, AdsBudget["period"] | undefined>
> = { BUDGET_MODE_DAY: "daily", BUDGET_MODE_TOTAL: "lifetime" }

/**
 * A TikTok budget as ours: `BUDGET_MODE_DAY` is daily, `BUDGET_MODE_TOTAL`
 * lifetime; unlimited, dynamic daily (an average over a week) and an unknown
 * mode have no amount we can show (Get campaigns v1.3, `budget_mode`).
 * "Remaining" is not read: it needs the lifetime spend, not the range's.
 */
export function tiktokBudgetOf(
  owner: { ownerLevel: "campaign" | "adSet"; ownerId: string },
  budget: TiktokBudget | null,
  currency: string,
): AdsBudget | null {
  if (!budget || budget.amount <= 0) {
    return null
  }
  const period = BUDGET_PERIOD_BY_MODE[budget.mode]
  return period
    ? { ...owner, period, amount: budget.amount, remaining: null, currency }
    : null
}

/** One advertiser's read of one level: its lists and its report rows (already summed per row id). */
export type TiktokAdvertiserRead = {
  advertiserId: string
  name: string | null
  currency: string
  timezone: string | null
  campaigns: TiktokCampaign[]
  adGroups: TiktokAdGroup[]
  ads: TiktokAd[]
  /** Name, own switch and secondary status of Upgraded Smart+ ads themselves (`/smart_plus/ad/get/`), by `smart_plus_ad_id`. */
  smartPlusAds: Record<
    string,
    {
      name: string | null
      operationStatus: string | null
      secondaryStatus: string | null
    }
  >
  report: TiktokSummedRow[]
}

/** TikTok's two conversation numbers on a row. */
export type TiktokRowNotes = Pick<
  ConversionMetrics,
  "tiktokDirectMessageConversations" | "tiktokMessagingAppConversations"
>

export type TiktokNetworkRow = AdsNetworkRow & { tiktok: TiktokRowNotes }

/** An ad as the seller sees it (`ad_id_v2`), with every id a click on it can carry and its parents. */
export type TiktokAdRef = {
  id: string
  /** The ids `/ad/get/` lists for it: its creatives' `ad_id`s and its own id. */
  clickedIds: string[]
  campaignId: string | null
  adSetId: string | null
  /** The advertiser that owns the ad. */
  adAccountId: string
}

/** Every ad of an advertiser, keyed by the id the seller sees. */
export function adRefsOf(read: TiktokAdvertiserRead): TiktokAdRef[] {
  const refs = new Map<string, TiktokAdRef>()
  for (const ad of read.ads) {
    const id = canonicalAdIdOf(ad)
    const found = refs.get(id)
    if (found) {
      found.clickedIds = [...new Set([...found.clickedIds, ad.adId])]
      continue
    }
    refs.set(id, {
      id,
      clickedIds: [...new Set([id, ad.adId])],
      campaignId: ad.campaignId,
      adSetId: ad.adGroupId,
      adAccountId: read.advertiserId,
    })
  }
  return [...refs.values()]
}

const byId = <T extends { id: string }>(items: readonly T[]) =>
  new Map(items.map((item) => [item.id, item]))

const NOT_LISTED = { operationStatus: null, secondaryStatus: null }

type RowParts = {
  id: string
  name: string | null
  campaignId: string | null
  adSetId: string | null
  adSetName: string | null
  operationStatus: string | null
}

/** The entity parts of each row of a level: listed objects and every one with delivery in the range. */
function entitiesOf(level: AdsLevel, read: TiktokAdvertiserRead): RowParts[] {
  const reported = byId(read.report)
  const adGroups = byId(read.adGroups)
  if (level === "campaign") {
    const listed = byId(read.campaigns)
    return [...new Set([...listed.keys(), ...reported.keys()])].map((id) => ({
      id,
      name: listed.get(id)?.name ?? reported.get(id)?.campaignName ?? null,
      campaignId: id,
      adSetId: null,
      adSetName: null,
      operationStatus: ownStatusOf(listed.get(id) ?? NOT_LISTED),
    }))
  }
  if (level === "adSet") {
    return [...new Set([...adGroups.keys(), ...reported.keys()])].map((id) => {
      const listed = adGroups.get(id)
      const delivery = reported.get(id)
      const name = listed?.name ?? delivery?.adGroupName ?? null
      return {
        id,
        name,
        campaignId: listed?.campaignId ?? delivery?.campaignId ?? null,
        adSetId: id,
        adSetName: name,
        operationStatus: ownStatusOf(listed ?? NOT_LISTED),
      }
    })
  }
  const listed = new Map<string, TiktokAd>()
  for (const ad of read.ads) {
    const id = canonicalAdIdOf(ad)
    // The ad's own entry (Manual / Smart+) wins over one of its creatives.
    if (!listed.has(id) || ad.adId === id) {
      listed.set(id, ad)
    }
  }
  return [...new Set([...listed.keys(), ...reported.keys()])].map((id) => {
    const ad = listed.get(id)
    const delivery = reported.get(id)
    const isUpgraded = ad !== undefined && ad.smartPlusAdId === id
    const smartPlus = isUpgraded ? read.smartPlusAds[id] : undefined
    const adSetId = ad?.adGroupId ?? delivery?.adGroupId ?? null
    return {
      id,
      // An Upgraded Smart+ ad has its own name and switch; a creative's are not it.
      name: isUpgraded
        ? (smartPlus?.name ?? null)
        : (ad?.name ?? delivery?.adName ?? null),
      campaignId: ad?.campaignId ?? delivery?.campaignId ?? null,
      adSetId,
      adSetName:
        (adSetId === null ? null : adGroups.get(adSetId)?.name) ??
        delivery?.adGroupName ??
        null,
      // Deletion and switch of an Upgraded Smart+ ad come only from the ad itself,
      // never from one of its creatives (their own deletion is theirs alone).
      operationStatus: ownStatusOf(
        isUpgraded ? (smartPlus ?? NOT_LISTED) : (ad ?? NOT_LISTED),
      ),
    }
  })
}

/**
 * The rows of one level of one advertiser. The budget is the campaign's when
 * it has one, else the ad group's (never summed); status is the object's own
 * switch.
 */
export function tiktokRowsOf(
  level: AdsLevel,
  read: TiktokAdvertiserRead,
): TiktokNetworkRow[] {
  const campaigns = byId(read.campaigns)
  const adGroups = byId(read.adGroups)
  const reported = byId(read.report)
  const { currency } = read
  return entitiesOf(level, read).map((entity): TiktokNetworkRow => {
    const delivery = reported.get(entity.id)
    const campaign =
      entity.campaignId === null ? undefined : campaigns.get(entity.campaignId)
    const adGroup =
      entity.adSetId === null ? undefined : adGroups.get(entity.adSetId)
    const budget =
      (campaign
        ? tiktokBudgetOf(
            { ownerLevel: "campaign", ownerId: campaign.id },
            campaign.budget,
            currency,
          )
        : null) ??
      (adGroup
        ? tiktokBudgetOf(
            { ownerLevel: "adSet", ownerId: adGroup.id },
            adGroup.budget,
            currency,
          )
        : null)
    return {
      network: "tiktok",
      level,
      id: entity.id,
      name: entity.name,
      campaignId: entity.campaignId,
      campaignName: campaign?.name ?? delivery?.campaignName ?? null,
      adSetId: level === "campaign" ? null : entity.adSetId,
      adSetName: level === "campaign" ? null : entity.adSetName,
      adAccountId: read.advertiserId,
      currency,
      configuredStatus: entity.operationStatus,
      effectiveStatus: null,
      issues: [],
      reviewFeedback: [],
      schedule: null,
      status: tiktokStatusOf(entity.operationStatus),
      budget,
      hadDelivery: delivery !== undefined,
      metrics: tiktokNetworkMetricsOf(delivery?.metrics),
      tiktok: {
        tiktokDirectMessageConversations:
          delivery?.metrics.directMessageConversations ?? null,
        tiktokMessagingAppConversations:
          delivery?.metrics.messagingAppConversations ?? null,
      },
    }
  })
}

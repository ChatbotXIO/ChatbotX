import {
  type AdsCreative,
  type AdsCreativesFailure,
  CREATIVE_RANKING_RULES,
  type CreativeSortKey,
  type ReadyAdsCreatives,
} from "@chatbotx.io/business/ads-creatives/schema"
import type { BlockedReportOutcome, RetryQuery } from "./report-outcome"

/** The direction that puts the best creative first for a sort key: the server's own table. */
export const bestFirstOf = (key: CreativeSortKey): "asc" | "desc" =>
  CREATIVE_RANKING_RULES[key].bestFirst

/** The sort's labels, one per key (an exhaustive map: a new key fails the type check). */
export const CREATIVE_SORT_LABEL_KEYS = {
  spend: "ads.performance.metrics.spend",
  impressions: "ads.performance.metrics.impressions",
  ctr: "ads.performance.metrics.ctr",
  linkCtr: "ads.creatives.sort.linkCtr",
  cpc: "ads.performance.metrics.cpc",
  cpm: "ads.performance.metrics.cpm",
  conversations: "ads.performance.metrics.conversations",
  costPerConversation: "ads.performance.metrics.costPerConversation",
  closedOrders: "ads.creatives.sort.closedOrders",
  revenue: "ads.creatives.sort.revenue",
  messagingConversationsStarted:
    "ads.performance.metrics.messagingConversationsStarted",
} as const satisfies Record<CreativeSortKey, string>

/** The currencies of the filtered creatives' revenue, for the revenue sort (sorted, as the Ads tab does). */
export const revenueCurrenciesOf = (
  totals: ReadyAdsCreatives["totals"],
): string[] =>
  [
    ...new Set(
      (totals.ours.revenueByCurrency ?? []).map((entry) => entry.currency),
    ),
  ].sort()

/** Only an https image is shown: anything else (http, data:, a relative path) gets the placeholder. */
export function safeThumbnailUrl(url: string | null): string | null {
  if (!url) {
    return null
  }
  try {
    return new URL(url).protocol === "https:" ? url : null
  } catch {
    return null
  }
}

/** Below this side a source image is shown at its own size, not stretched to the card. */
export const SMALL_IMAGE_SIDE = 200

/** Below this side an image is not a picture (a 21x21 share thumbnail): it gets the placeholder. */
export const TINY_IMAGE_SIDE = 64

export const isTinyImage = (image: {
  naturalWidth: number
  naturalHeight: number
}): boolean =>
  image.naturalWidth > 0 &&
  Math.min(image.naturalWidth, image.naturalHeight) < TINY_IMAGE_SIDE

export const isSmallImage = (image: {
  naturalWidth: number
  naturalHeight: number
}): boolean =>
  image.naturalWidth > 0 &&
  Math.max(image.naturalWidth, image.naturalHeight) < SMALL_IMAGE_SIDE

/**
 * The Ads tab narrowed to one creative's ads (all statuses, so its count is the
 * card's), over the same dates and scope.
 * Hours of a link are not carried: the report counts whole days.
 */
export function buildCreativeAdsHref(input: {
  workspaceId: string
  adAccountId: string
  creativeId: string
  range: { from: string; to: string }
  channel: string | null
  inboxIds: readonly string[]
}): string {
  const params = new URLSearchParams({
    level: "ad",
    account: input.adAccountId,
    creative: input.creativeId,
    // The card counts every ad of the creative, deleted ones too: the Ads tab's default would hide them.
    status: "all",
    from: input.range.from,
    to: input.range.to,
  })
  if (input.channel) {
    params.set("channel", input.channel)
  }
  if (input.inboxIds.length > 0) {
    params.set("inboxIds", input.inboxIds.join(","))
  }
  return `/space/${input.workspaceId}/ads/ad-performance?${params.toString()}`
}

/**
 * Ranked creatives first, then the ones the ratio sort cannot rank (too few
 * impressions). The server already orders them so; this only names the two
 * groups, keeping each one's order.
 */
export function splitByRank(creatives: readonly AdsCreative[]): {
  ranked: AdsCreative[]
  notRanked: AdsCreative[]
} {
  return {
    ranked: creatives.filter((creative) => creative.rankEligible),
    notRanked: creatives.filter((creative) => !creative.rankEligible),
  }
}

/** Why a card has no value for a metric. */
export type CreativeMissingReason =
  | NonNullable<AdsCreative["ours"]["costPerConversation"]["reason"]>
  | "notEnoughData"
  | "notCounted"
  | "noValue"

export const CREATIVE_MISSING_REASON_KEYS = {
  partlyCounted: "ads.creatives.missing.partlyCounted",
  timezoneMismatch: "ads.creatives.missing.timezoneMismatch",
  noConversations: "ads.creatives.missing.noConversations",
  notEnoughData: "ads.creatives.missing.notEnoughData",
  notCounted: "ads.creatives.missing.notCounted",
  noValue: "ads.creatives.missing.noValue",
} as const satisfies Record<CreativeMissingReason, string>

/** One number of a card: how to write it, and why it is missing when it is. */
export interface CreativeMetric {
  /** The ad account's currency for a money value. */
  currency: string
  format: "money" | "count" | "percent"
  reason: CreativeMissingReason | null
  value: number | null
}

const metric = (
  format: CreativeMetric["format"],
  value: number | null,
  currency: string,
  reason: CreativeMissingReason = "noValue",
): CreativeMetric => ({
  format,
  value,
  currency,
  reason: value === null ? reason : null,
})

/**
 * The value a creative has for a sort key, as the card shows it. A revenue
 * amount is in `revenueCurrency` (the page's choice); the others in the ad
 * account's currency.
 */
export function creativeMetricOf(
  creative: AdsCreative,
  key: CreativeSortKey,
  accountCurrency: string,
  revenueCurrency: string | null,
): CreativeMetric {
  const { metrics, ours } = creative
  // A ratio over too few impressions says nothing: the group text says why.
  const ratioReason: CreativeMissingReason = creative.rankReason ?? "noValue"
  switch (key) {
    case "spend":
      return metric("money", metrics.spend, accountCurrency)
    case "impressions":
      return metric("count", metrics.impressions, accountCurrency)
    case "ctr":
      return metric("percent", metrics.ctr, accountCurrency, ratioReason)
    case "linkCtr":
      return metric("percent", metrics.linkCtr, accountCurrency, ratioReason)
    case "cpc":
      return metric("money", metrics.cpc, accountCurrency, ratioReason)
    case "cpm":
      return metric("money", metrics.cpm, accountCurrency, ratioReason)
    case "conversations":
      return metric("count", ours.conversations, accountCurrency, "notCounted")
    case "costPerConversation":
      return metric(
        "money",
        ours.costPerConversation.value,
        accountCurrency,
        ours.costPerConversation.reason ?? ratioReason,
      )
    case "closedOrders":
      return metric("count", ours.closedOrders, accountCurrency, "notCounted")
    case "revenue": {
      if (ours.revenueByCurrency === null) {
        return metric("money", null, revenueCurrency ?? "", "notCounted")
      }
      const entry = ours.revenueByCurrency.find(
        (revenue) => revenue.currency === revenueCurrency,
      )
      return metric(
        "money",
        entry ? Number(entry.amount) : null,
        revenueCurrency ?? "",
      )
    }
    case "messagingConversationsStarted":
      return metric(
        "count",
        metrics.messagingConversationsStarted,
        accountCurrency,
      )
    default:
      return key satisfies never
  }
}

/** What a failed creatives answer shows: the report panel's block and reason (`tooManyRows` and the other size limits are cured by a narrower range, so they carry none). */
export const creativesOutcomeOf = (
  report: AdsCreativesFailure,
  retry: RetryQuery,
): BlockedReportOutcome => {
  const base = { kind: "blocked", block: report.state, retry } as const
  switch (report.state) {
    case "tooLarge":
      return report.reason === "tooManyAds"
        ? { ...base, reason: "tooManyAds" }
        : base
    case "unavailable":
      return {
        ...base,
        reason: report.reason,
        retryAfterSeconds: report.retryAfterSeconds,
      }
    default:
      return base
  }
}

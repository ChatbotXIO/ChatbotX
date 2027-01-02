import type {
  AccountAd,
  FacebookAccountInsight,
  FacebookReportingAdInsight,
} from "@chatbotx.io/integration-facebook-ads"
import { statusOfEffectiveStatus } from "./ad-performance-report-query"
import type {
  AdInsightProvenance,
  AdPerformanceRow,
  NetworkMetrics,
  ReadyAdPerformanceReport,
  ReportAdAccount,
} from "./ad-performance-report-schema"
import type { SnapshotMeta } from "./ad-performance-snapshot-store"

export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024

export const textEncoder = new TextEncoder()

export type Totals = ReadyAdPerformanceReport["totals"]

/** A stored row: the public row always has its ad account (the schema keeps it optional for readers). */
export type SnapshotRow = AdPerformanceRow & {
  adAccountId: string
  /** The Facebook Page that runs the ad (its creative's `actor_id`, from the inventory or the lookup); null when Meta did not return it. */
  pageId: string | null
  /** The ad's creative (its `creative.id` and `creative.name`, from the inventory or the lookup); null when Meta did not return them. */
  creativeId: string | null
  creativeName: string | null
}

export type Snapshot = SnapshotMeta & {
  /** Where the report's numbers came from (stored days or the network) and how late they are. */
  insights: AdInsightProvenance
  /** Null for a report over several ad accounts. */
  adAccount: ReadyAdPerformanceReport["adAccount"]
  currency: string
  /** The timezone the report's days are read in. */
  timezone: string
  adAccounts?: ReportAdAccount[]
  /** False when the workspace's ad account list was incomplete (an account may be missing from the sums). */
  accountsComplete?: false
  totals: Totals
  rows: SnapshotRow[]
  unattributed: ReadyAdPerformanceReport["unattributed"]
  otherAds: ReadyAdPerformanceReport["otherAds"]
  /** The report's ads left out of `rows` because the selected inboxes had no conversation from them: the chart still counts their leads and purchases. */
  quietAdIds: string[]
}

/** An insights row of any level, as the Meta readers parse it. */
type MetricSource = Pick<
  FacebookAccountInsight,
  | "spend"
  | "impressions"
  | "clicks"
  | "reach"
  | "frequency"
  | "ctr"
  | "cpc"
  | "cpm"
  | "linkClicks"
  | "linkCtr"
  | "linkCpc"
  | "conversationsStarted"
  | "newMessagingConversations"
  | "leads"
  | "purchases"
  | "purchaseValue"
  | "purchaseRoas"
  | "comments"
>

/** The network's numbers of an insights row; none (no delivery) is 0 delivery with every other number null. */
export function networkMetricsOf(
  insight: MetricSource | undefined,
): NetworkMetrics {
  return {
    spend: insight?.spend ?? 0,
    impressions: insight?.impressions ?? 0,
    reach: insight?.reach ?? null,
    frequency: insight?.frequency ?? null,
    clicks: insight?.clicks ?? 0,
    ctr: insight?.ctr ?? null,
    cpc: insight?.cpc ?? null,
    cpm: insight?.cpm ?? null,
    linkClicks: insight?.linkClicks ?? null,
    linkCtr: insight?.linkCtr ?? null,
    linkCpc: insight?.linkCpc ?? null,
    messagingConversationsStarted: insight?.conversationsStarted ?? null,
    newMessagingConversations: insight?.newMessagingConversations ?? null,
    leads: insight?.leads ?? null,
    purchases: insight?.purchases ?? null,
    purchaseValue: insight?.purchaseValue ?? null,
    purchaseRoas: insight?.purchaseRoas ?? null,
    comments: insight?.comments ?? null,
  }
}

const withConversations = (
  metrics: NetworkMetrics,
  conversations: number,
): Totals => ({
  ...metrics,
  conversations,
  costPerConversation: conversations > 0 ? metrics.spend / conversations : null,
})

/** Delivery metrics of an insights row next to our conversation count. */
export const metricsOf = (
  insight: MetricSource | undefined,
  conversations: number,
): Totals => withConversations(networkMetricsOf(insight), conversations)

/** An ad looked up by id: not in the inventory (archived or deleted) but it has numbers in the range. */
export type LookedAd = {
  name?: string
  status?: string
  effective_status?: string
  /** Only read when the numbers come from stored days (which do not carry them). */
  campaign?: { id: string; name?: string }
  adset?: { id: string; name?: string }
  creative?: { id?: string; name?: string; actor_id?: string }
}

type RowSources = {
  adAccountId: string
  inventory: AccountAd | undefined
  insight: FacebookReportingAdInsight | undefined
  looked: LookedAd | undefined
  conversations: number
}

export function rowOf(adId: string, from: RowSources): SnapshotRow {
  const { adAccountId, inventory, insight, looked, conversations } = from
  const providerStatus = inventory?.effective_status ?? looked?.effective_status
  return {
    adId,
    adName: inventory?.name ?? insight?.ad_name ?? looked?.name ?? null,
    campaignId:
      inventory?.campaign?.id ??
      insight?.campaign_id ??
      looked?.campaign?.id ??
      null,
    campaignName:
      inventory?.campaign?.name ??
      insight?.campaign_name ??
      looked?.campaign?.name ??
      null,
    adSetId:
      inventory?.adset?.id ?? insight?.adset_id ?? looked?.adset?.id ?? null,
    adSetName:
      inventory?.adset?.name ??
      insight?.adset_name ??
      looked?.adset?.name ??
      null,
    status: statusOfEffectiveStatus(providerStatus),
    providerStatus: providerStatus ?? null,
    configuredStatus: inventory?.status ?? looked?.status ?? null,
    issues: inventory?.issues_info ?? [],
    reviewFeedback: inventory?.ad_review_feedback ?? [],
    hadDelivery: insight !== undefined,
    adAccountId,
    pageId: inventory?.creative?.actor_id ?? looked?.creative?.actor_id ?? null,
    creativeId: inventory?.creative?.id ?? looked?.creative?.id ?? null,
    creativeName: inventory?.creative?.name ?? looked?.creative?.name ?? null,
    ...metricsOf(insight, conversations),
  }
}

/** The ratios of summed delivery, in Meta's units (`ctr` in percent, `cpm` per 1000 impressions). */
export const deliveryRatiosOf = (sums: {
  spend: number
  impressions: number
  clicks: number
}) => ({
  ctr: sums.impressions > 0 ? (sums.clicks / sums.impressions) * 100 : null,
  cpc: sums.clicks > 0 ? sums.spend / sums.clicks : null,
  cpm: sums.impressions > 0 ? (sums.spend / sums.impressions) * 1000 : null,
})

/** The sum of the values Meta sent; null when none of them did. */
export const sumReported = (values: (number | null)[]): number | null => {
  const reported = values.filter((value) => value !== null)
  return reported.length > 0
    ? reported.reduce((total, value) => total + value, 0)
    : null
}

/**
 * The network's numbers summed over `parts` (ads, ad sets or ad accounts of
 * one currency), every ratio recomputed from the sums in Meta's units (`ctr`
 * in percent, `cpm` per 1000 impressions, ROAS = purchase value / spend).
 * `reach` and `frequency` cannot be summed (people repeat across rows), so
 * they are null; an action count is null when no part reported it.
 */
export function sumNetworkMetrics(parts: NetworkMetrics[]): NetworkMetrics {
  const sum = (pick: (part: NetworkMetrics) => number) =>
    parts.reduce((total, part) => total + pick(part), 0)
  const reported = (pick: (part: NetworkMetrics) => number | null) =>
    sumReported(parts.map(pick))
  const spend = sum((part) => part.spend)
  const impressions = sum((part) => part.impressions)
  const clicks = sum((part) => part.clicks)
  const linkClicks = reported((part) => part.linkClicks)
  const purchaseValue = reported((part) => part.purchaseValue)
  return {
    spend,
    impressions,
    reach: null,
    frequency: null,
    clicks,
    ...deliveryRatiosOf({ spend, impressions, clicks }),
    linkClicks,
    linkCtr:
      linkClicks !== null && impressions > 0
        ? (linkClicks / impressions) * 100
        : null,
    linkCpc: linkClicks !== null && linkClicks > 0 ? spend / linkClicks : null,
    messagingConversationsStarted: reported(
      (part) => part.messagingConversationsStarted,
    ),
    newMessagingConversations: reported(
      (part) => part.newMessagingConversations,
    ),
    leads: reported((part) => part.leads),
    purchases: reported((part) => part.purchases),
    purchaseValue,
    purchaseRoas:
      purchaseValue !== null && spend > 0 ? purchaseValue / spend : null,
    comments: reported((part) => part.comments),
  }
}

export const conversationsOf = (rows: AdPerformanceRow[]): number =>
  rows.reduce((total, row) => total + row.conversations, 0)

/** The totals of an inbox-narrowed report: sums of the surviving rows (the account-level insights cover ads outside the inboxes). */
export const totalsOfRows = (rows: AdPerformanceRow[]): Totals =>
  withConversations(sumNetworkMetrics(rows), conversationsOf(rows))

/** The totals of several ad accounts: the sum of each account's own account-level insights (an account without delivery adds nothing). */
export const totalsOfAccountInsights = (
  insights: (MetricSource | undefined)[],
  conversations: number,
): Totals =>
  withConversations(
    sumNetworkMetrics(insights.map(networkMetricsOf)),
    conversations,
  )

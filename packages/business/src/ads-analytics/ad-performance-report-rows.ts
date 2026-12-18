import type {
  AccountAd,
  FacebookAccountInsight,
  FacebookReportingAdInsight,
} from "@chatbotx.io/integration-facebook-ads"
import { statusOfEffectiveStatus } from "./ad-performance-report-query"
import type {
  AdPerformanceRow,
  ReadyAdPerformanceReport,
  ReportAdAccount,
} from "./ad-performance-report-schema"
import type { SnapshotMeta } from "./ad-performance-snapshot-store"

export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024

export const textEncoder = new TextEncoder()

export type Totals = ReadyAdPerformanceReport["totals"]

/** A stored row: the public row always has its ad account (the schema keeps it optional for readers). */
export type SnapshotRow = AdPerformanceRow & { adAccountId: string }

export type Snapshot = SnapshotMeta & {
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

type MetricSource = Pick<
  FacebookAccountInsight,
  | "spend"
  | "impressions"
  | "clicks"
  | "reach"
  | "ctr"
  | "cpc"
  | "cpm"
  | "conversationsStarted"
>

/** Delivery metrics of an insights row (none: 0 delivery, nothing to divide) next to our conversation count. */
export function metricsOf(
  insight: MetricSource | undefined,
  conversations: number,
): Totals {
  const spend = insight?.spend ?? 0
  return {
    spend,
    impressions: insight?.impressions ?? 0,
    reach: insight?.reach ?? null,
    clicks: insight?.clicks ?? 0,
    ctr: insight?.ctr ?? null,
    cpc: insight?.cpc ?? null,
    cpm: insight?.cpm ?? null,
    messagingConversationsStarted: insight?.conversationsStarted ?? null,
    conversations,
    costPerConversation: conversations > 0 ? spend / conversations : null,
  }
}

type RowSources = {
  adAccountId: string
  inventory: AccountAd | undefined
  insight: FacebookReportingAdInsight | undefined
  looked: { name?: string; effective_status?: string } | undefined
  conversations: number
}

export function rowOf(adId: string, from: RowSources): SnapshotRow {
  const { adAccountId, inventory, insight, looked, conversations } = from
  const providerStatus = inventory?.effective_status ?? looked?.effective_status
  return {
    adId,
    adName: inventory?.name ?? insight?.ad_name ?? looked?.name ?? null,
    campaignId: inventory?.campaign?.id ?? insight?.campaign_id ?? null,
    campaignName: inventory?.campaign?.name ?? insight?.campaign_name ?? null,
    adSetId: inventory?.adset?.id ?? insight?.adset_id ?? null,
    adSetName: inventory?.adset?.name ?? insight?.adset_name ?? null,
    status: statusOfEffectiveStatus(providerStatus),
    providerStatus: providerStatus ?? null,
    hadDelivery: insight !== undefined,
    adAccountId,
    ...metricsOf(insight, conversations),
  }
}

type SummedMetrics = Pick<
  Totals,
  "spend" | "impressions" | "clicks" | "messagingConversationsStarted"
>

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

/**
 * Totals summed over `parts` (ads or ad accounts of one currency), ratios
 * recomputed from the sums in Meta's units (`ctr` in percent, `cpm` per 1000
 * impressions). `reach` cannot be summed (people repeat across ads and
 * accounts), so it is null.
 */
function totalsOfSums(parts: SummedMetrics[], conversations: number): Totals {
  const sum = (pick: (part: SummedMetrics) => number) =>
    parts.reduce((total, part) => total + pick(part), 0)
  const spend = sum((part) => part.spend)
  const impressions = sum((part) => part.impressions)
  const clicks = sum((part) => part.clicks)
  const started = parts.flatMap((part) =>
    part.messagingConversationsStarted === null
      ? []
      : [part.messagingConversationsStarted],
  )
  return {
    spend,
    impressions,
    reach: null,
    clicks,
    ...deliveryRatiosOf({ spend, impressions, clicks }),
    messagingConversationsStarted:
      started.length > 0 ? started.reduce((total, n) => total + n, 0) : null,
    conversations,
    costPerConversation: conversations > 0 ? spend / conversations : null,
  }
}

export const conversationsOf = (rows: AdPerformanceRow[]): number =>
  rows.reduce((total, row) => total + row.conversations, 0)

/** The totals of an inbox-narrowed report: sums of the surviving rows (the account-level insights cover ads outside the inboxes). */
export const totalsOfRows = (rows: AdPerformanceRow[]): Totals =>
  totalsOfSums(rows, conversationsOf(rows))

/** The totals of several ad accounts: the sum of each account's own account-level insights (an account without delivery adds nothing). */
export const totalsOfAccountInsights = (
  insights: (MetricSource | undefined)[],
  conversations: number,
): Totals =>
  totalsOfSums(
    insights.map((insight) => ({
      spend: insight?.spend ?? 0,
      impressions: insight?.impressions ?? 0,
      clicks: insight?.clicks ?? 0,
      messagingConversationsStarted: insight?.conversationsStarted ?? null,
    })),
    conversations,
  )

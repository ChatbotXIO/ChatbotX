import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import type { AdsTimeReportMetrics } from "../ads-attribution/time-report-schema"
import type { TimeExportColumnId } from "./export-schema"

/** Conversations of one network (`null`: clicks that did not say); null when the period is not counted. */
export function networkCount(
  metrics: AdsTimeReportMetrics,
  network: ContactActivityAdProvider | null,
): number | null {
  if (metrics.conversationsFromAds === null) {
    return null
  }
  return (
    metrics.conversationsFromAds.find((entry) => entry.network === network)
      ?.count ?? 0
  )
}

/** Conversations from every network; null when the period is not counted. */
export const adConversationTotal = (
  metrics: AdsTimeReportMetrics,
): number | null =>
  metrics.conversationsFromAds === null
    ? null
    : metrics.conversationsFromAds.reduce((sum, entry) => sum + entry.count, 0)

/** The number of one Time column (not revenue) for a bucket or the totals; null when unknown. */
export function timeColumnValue(
  id: Exclude<TimeExportColumnId, "revenue">,
  metrics: AdsTimeReportMetrics,
): number | null {
  switch (id) {
    case "adConversations":
      return adConversationTotal(metrics)
    case "conversations.other":
      return networkCount(metrics, null)
    case "conversations.meta":
    case "conversations.google":
    case "conversations.tiktok":
    case "conversations.zalo":
    case "conversations.line":
    case "conversations.telegram":
      return networkCount(
        metrics,
        id.slice("conversations.".length) as ContactActivityAdProvider,
      )
    case "organicConversations":
      return metrics.organicConversations
    case "allConversations":
      return metrics.allConversations
    case "phones":
      return metrics.phonesFromAds
    default:
      return metrics[id]
  }
}

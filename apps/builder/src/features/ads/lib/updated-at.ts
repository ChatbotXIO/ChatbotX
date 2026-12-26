import type { InsightProvenance } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"

/**
 * When the numbers on screen were last read: the stored days' read time when
 * they came from our copy (none when every day is final: there is no read time
 * to claim), else the report's own build time.
 */
export const updatedAtOf = (report: {
  dataAsOf: number
  insights: Pick<InsightProvenance, "delivery">
}): number | null =>
  report.insights.delivery.source === "live"
    ? report.dataAsOf
    : report.insights.delivery.dataAsOf

/** "10:42" for today, the date and time for an earlier day (a stored copy can be days old). */
export function formatUpdatedAt(
  locale: string,
  at: number,
  now: number = Date.now(),
): string {
  const isToday = new Date(at).toDateString() === new Date(now).toDateString()
  return new Intl.DateTimeFormat(
    locale,
    isToday
      ? { timeStyle: "short" }
      : { dateStyle: "medium", timeStyle: "short" },
  ).format(at)
}

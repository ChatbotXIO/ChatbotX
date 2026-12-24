import { rangeDays } from "@chatbotx.io/business/ads-analytics/date-range"
import { localHoursInstants } from "@chatbotx.io/business/ads-attribution/time-buckets"
import type {
  AdsTimeReport,
  AdsTimeReportMetrics,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"
import {
  MAX_HOURLY_TIME_REPORT_DAYS,
  MAX_TIME_REPORT_INBOXES,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"
import type { TimeExportColumnId } from "@chatbotx.io/business/ads-export/export-schema"
import { adConversationTotal } from "@chatbotx.io/business/ads-export/time-columns"
import type { useTranslations } from "next-intl"
import { formatCurrencyValue } from "@/features/integration-google-ads/lib/stats-format"

// One rule for the table and the CSV export (`ads.exportReport`).
export {
  adConversationTotal,
  networkCount,
} from "@chatbotx.io/business/ads-export/time-columns"

export type AdsTimeBucket = AdsTimeReport["buckets"][number]
export type AdsTimeNetwork = NonNullable<
  NonNullable<AdsTimeReportMetrics["conversationsFromAds"]>[number]["network"]
>
/** A network column: a known network, or `null` for clicks that did not say. */
export type AdsTimeNetworkColumn = AdsTimeNetwork | null

/** Brand names, not translated. */
export const NETWORK_LABELS: Record<AdsTimeNetwork, string> = {
  meta: "Meta",
  google: "Google",
  tiktok: "TikTok",
  zalo: "Zalo",
  line: "LINE",
  telegram: "Telegram",
}

/** A network's brand name; "Other" for clicks that did not say. */
export const networkLabel = (
  network: AdsTimeNetworkColumn,
  t: ReturnType<typeof useTranslations>,
): string => (network ? NETWORK_LABELS[network] : t("ads.time.networkOther"))

/** The hours of the range in the workspace timezone: `fromHour` of the first day up to (not including) `toHour` of the last. */
export type AdsTimeHours = { fromHour: number; toHour: number }

/** The start hours a range can have: 0 to 23. */
export const FROM_HOURS: readonly number[] = Array.from(
  { length: 24 },
  (_, hour) => hour,
)
/** The end hours a range can have: 1 to 24, where 24 is the end of the day. */
export const TO_HOURS: readonly number[] = FROM_HOURS.map((hour) => hour + 1)
export const WHOLE_DAY_HOURS: AdsTimeHours = { fromHour: 0, toHour: 24 }

/**
 * The URL's hours, or the whole days when a one-day range ends before it
 * starts. Only the two hours are returned: callers pass the whole URL state,
 * whose raw `from`/`to` must never be spread over the resolved range.
 */
export const rangeHours = (
  range: { from: string; to: string },
  { fromHour, toHour }: AdsTimeHours,
): AdsTimeHours =>
  range.from === range.to && toHour <= fromHour
    ? WHOLE_DAY_HOURS
    : { fromHour, toHour }

/** The instants the Time report is asked for: the range's local days and hours in the workspace timezone. */
export function timeReportInstants(
  range: { from: string; to: string } & AdsTimeHours,
  timezone: string,
): { from: string; to: string } {
  const { from, to } = localHoursInstants(range, timezone)
  return { from: from.toISOString(), to: to.toISOString() }
}

/** An hour as a clock time in `locale`: 0 is the start of the day, 24 its end ("24:00"). */
export const formatClockHour = (locale: string, hour: number): string =>
  new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: hour === 24 ? "h24" : "h23",
    timeZone: "UTC",
  }).format(Date.UTC(2000, 0, 1, hour % 24))

/** Hour buckets need a range of at most 31 local days. */
export const allowsHourBuckets = (range: {
  from: string
  to: string
}): boolean => rangeDays(range.from, range.to) <= MAX_HOURLY_TIME_REPORT_DAYS

/** The inboxes the server accepts: known ones, at most the limit. */
export const usableInboxIds = (
  urlIds: readonly string[],
  knownIds: ReadonlySet<string>,
): string[] =>
  [...new Set(urlIds)]
    .filter((id) => knownIds.has(id))
    .slice(0, MAX_TIME_REPORT_INBOXES)

/** Networks that have a conversation count in any bucket (or the total), in report order, unknown last. */
export function networkColumns(report: AdsTimeReport): AdsTimeNetworkColumn[] {
  const seen = new Set<AdsTimeNetworkColumn>()
  for (const metrics of [...report.buckets, report.totals]) {
    for (const entry of metrics.conversationsFromAds ?? []) {
      seen.add(entry.network)
    }
  }
  const known = (Object.keys(NETWORK_LABELS) as AdsTimeNetwork[]).filter(
    (network) => seen.has(network),
  )
  return seen.has(null) ? [...known, null] : known
}

/** Whether a fully counted range has nothing to show: every count is 0. */
export function isEmptyReport(report: AdsTimeReport): boolean {
  const { totals } = report
  return (
    totals.coverage.complete &&
    totals.orderCoverage.complete &&
    [
      adConversationTotal(totals),
      totals.organicConversations ?? 0,
      totals.allConversations ?? 0,
      totals.phonesFromAds,
      totals.newOrders,
      totals.closedOrders,
      totals.unknownOrders,
    ].every((count) => count === 0)
  )
}

/** Whether a bucket reaches past the instant after which its numbers can still grow. */
export const isProvisional = (
  bucket: AdsTimeBucket,
  provisionalSince: string,
): boolean => new Date(bucket.end) > new Date(provisionalSince)

/**
 * One label per bucket, in the workspace timezone. A repeated local hour (the
 * clock goes back) gets its offset, so two buckets never read the same.
 */
export function bucketLabels(
  buckets: readonly Pick<AdsTimeBucket, "start">[],
  options: { bucket: "day" | "hour"; locale: string; timezone: string },
): string[] {
  const { bucket, locale, timezone } = options
  const label = new Intl.DateTimeFormat(
    locale,
    bucket === "hour"
      ? { dateStyle: "short", timeStyle: "short", timeZone: timezone }
      : { dateStyle: "medium", timeZone: timezone },
  )
  const offset = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    timeZoneName: "shortOffset",
  })
  const labels = buckets.map((item) => label.format(new Date(item.start)))
  const counts = new Map<string, number>()
  for (const text of labels) {
    counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  return labels.map((text, index) => {
    const start = buckets[index]?.start
    if (!start || (counts.get(text) ?? 0) < 2) {
      return text
    }
    const zone = offset
      .formatToParts(new Date(start))
      .find((part) => part.type === "timeZoneName")?.value
    return zone ? `${text} ${zone}` : text
  })
}

/** Close rate as a percentage; null stays null. */
export const formatCloseRate = (locale: string, rate: number | null): string =>
  rate === null
    ? "-"
    : new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(rate)

/** One formatted amount per currency, never added together. */
export const formatRevenue = (
  locale: string,
  revenue: AdsTimeReportMetrics["revenueByCurrency"],
): string[] | null =>
  revenue === null
    ? null
    : revenue.map(({ amount, currency }) =>
        formatCurrencyValue(locale, amount, currency),
      )

/** The Time table's columns as `ads.exportReport` ids, in the table's order: one conversation column per network shown. */
export const timeExportColumns = (
  report: AdsTimeReport,
): TimeExportColumnId[] => [
  "adConversations",
  ...networkColumns(report).map(
    (network): TimeExportColumnId => `conversations.${network ?? "other"}`,
  ),
  "organicConversations",
  "allConversations",
  "phones",
  "newOrders",
  "closedOrders",
  "unknownOrders",
  "closeRate",
  "revenue",
]

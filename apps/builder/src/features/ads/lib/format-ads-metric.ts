// Formatters take the next-intl locale explicitly: it is identical on the
// server render and client hydration, unlike the Intl default locale.
//
// `currency` is the ISO currency of the report's ad accounts. When it is null
// (mixed-currency accounts or no insights) render a bare number instead of
// stamping a (wrong) currency symbol on the value.
export function formatMoney(
  locale: string,
  value: number | null,
  currency: string | null,
): string {
  if (value === null) {
    return "-"
  }
  return new Intl.NumberFormat(
    locale,
    currency ? { style: "currency", currency } : { maximumFractionDigits: 2 },
  ).format(value)
}

export function formatCount(locale: string, value: number | null): string {
  return value === null ? "-" : value.toLocaleString(locale)
}

/** A percentage Meta already gives as one (2.5 = 2.5%), or "-" when it has none. */
export const formatMetaPercent = (value: number | null): string =>
  value === null ? "-" : `${value.toFixed(2)}%`

type MetricFormatContext = { currency: string | null; locale: string }

const METRIC_FORMATTERS = {
  money: (value, { currency, locale }) => formatMoney(locale, value, currency),
  count: (value, { locale }) => formatCount(locale, value),
  // Meta reports CTR as a percentage already (2.5 = 2.5%).
  metaPercent: formatMetaPercent,
} as const satisfies Record<
  string,
  (value: number | null, context: MetricFormatContext) => string
>

/**
 * The report metrics, shared by the Overview cards and the Ads table: where the
 * number comes from (Facebook or our conversations), how it is written and its
 * label. Order is the table's column order.
 */
export const AD_METRICS = {
  spend: {
    source: "facebook",
    format: "money",
    labelKey: "ads.performance.metrics.spend",
  },
  impressions: {
    source: "facebook",
    format: "count",
    labelKey: "ads.performance.metrics.impressions",
  },
  reach: {
    source: "facebook",
    format: "count",
    labelKey: "ads.performance.metrics.reach",
  },
  // Meta's click numbers on the pages are its link clicks; the API keeps the all-click fields.
  linkClicks: {
    source: "facebook",
    format: "count",
    labelKey: "ads.performance.metrics.clicks",
  },
  linkCpc: {
    source: "facebook",
    format: "money",
    labelKey: "ads.performance.metrics.cpc",
  },
  linkCtr: {
    source: "facebook",
    format: "metaPercent",
    labelKey: "ads.performance.metrics.ctr",
  },
  cpm: {
    source: "facebook",
    format: "money",
    labelKey: "ads.performance.metrics.cpm",
  },
  messagingConversationsStarted: {
    source: "facebook",
    format: "count",
    labelKey: "ads.performance.metrics.messagingConversationsStarted",
  },
  conversations: {
    source: "conversations",
    format: "count",
    labelKey: "ads.performance.metrics.conversations",
  },
  costPerConversation: {
    source: "conversations",
    format: "money",
    labelKey: "ads.performance.metrics.costPerConversation",
  },
} as const satisfies Record<
  string,
  {
    source: "facebook" | "conversations"
    format: keyof typeof METRIC_FORMATTERS
    labelKey: string
  }
>

export type AdMetricKey = keyof typeof AD_METRICS

export function formatAdMetric(
  key: AdMetricKey,
  value: number | null,
  context: MetricFormatContext,
): string {
  return METRIC_FORMATTERS[AD_METRICS[key].format](value, context)
}

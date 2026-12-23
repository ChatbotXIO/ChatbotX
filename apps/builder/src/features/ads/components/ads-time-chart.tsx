"use client"

import type { AdsTimeReport } from "@chatbotx.io/business/ads-attribution/time-report-schema"
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@chatbotx.io/ui/components/ui/chart"
import { useLocale, useTranslations } from "next-intl"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { adConversationTotal, bucketLabels } from "../lib/ads-time-report"
import { formatCount } from "../lib/format-ads-metric"

/** Dots on the lines only while buckets are wide enough to tell apart. */
const MAX_DOTTED_BUCKETS = 31

const SERIES = [
  { key: "phones", labelKey: "ads.time.chart.phones", color: "emerald-600" },
  {
    key: "conversations",
    labelKey: "ads.time.chart.conversations",
    color: "blue-500",
  },
  { key: "orders", labelKey: "ads.time.chart.orders", color: "violet-500" },
] as const

/**
 * Phones, conversations and new orders from ads, one point per bucket, oldest
 * first. A bucket that is not counted is a gap in the line, never a zero.
 */
export function AdsTimeChart({
  bucket,
  report,
}: {
  bucket: "day" | "hour"
  report: AdsTimeReport
}) {
  const t = useTranslations()
  const locale = useLocale()
  const labels = bucketLabels(report.buckets, {
    bucket,
    locale,
    timezone: report.timezone,
  })
  const points = report.buckets.map((item, index) => ({
    label: labels[index] ?? item.start,
    phones: item.phonesFromAds,
    conversations: adConversationTotal(item),
    orders: item.newOrders,
  }))
  const config: ChartConfig = Object.fromEntries(
    SERIES.map(({ key, labelKey, color }) => [
      key,
      { label: t(labelKey), color: `var(--color-${color})` },
    ]),
  )

  return (
    <ChartContainer
      aria-label={t("ads.time.chart.description")}
      className="aspect-auto h-60 w-full"
      config={config}
      role="img"
    >
      <AreaChart accessibilityLayer={false} data={points}>
        <CartesianGrid vertical={false} />
        <XAxis
          axisLine={false}
          dataKey="label"
          minTickGap={32}
          tickLine={false}
        />
        <YAxis
          allowDecimals={false}
          axisLine={false}
          tickLine={false}
          width={40}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              formatter={(value, name) => (
                <div className="flex w-full items-center justify-between gap-4">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-[2px]"
                      style={{ background: `var(--color-${name})` }}
                    />
                    {config[String(name)]?.label}
                  </span>
                  <span className="font-medium tabular-nums">
                    {formatCount(locale, Number(value))}
                  </span>
                </div>
              )}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {SERIES.map(({ key }) => (
          <Area
            connectNulls={false}
            dataKey={key}
            dot={points.length <= MAX_DOTTED_BUCKETS}
            fill={`var(--color-${key})`}
            fillOpacity={0.15}
            key={key}
            stroke={`var(--color-${key})`}
            strokeWidth={2}
            type="monotone"
          />
        ))}
      </AreaChart>
    </ChartContainer>
  )
}

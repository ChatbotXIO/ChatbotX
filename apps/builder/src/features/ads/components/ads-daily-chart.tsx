"use client"

import type { DailyPerformancePoint } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@chatbotx.io/ui/components/ui/chart"
import { formatCompactNumber } from "@chatbotx.io/ui/lib/number-format"
import { useLocale, useTranslations } from "next-intl"
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts"
import { parseLocalDateKey } from "../lib/ads-date-key"
import { formatCount, formatMoney } from "../lib/format-ads-metric"

const SPEND_AXIS = "spend"
const CONVERSATIONS_AXIS = "conversations"
/** Dots on the line only while days are wide enough to tell apart. */
const MAX_DOTTED_DAYS = 31

type ChartPoint = Pick<DailyPerformancePoint, "conversations" | "date"> &
  Partial<
    Pick<
      DailyPerformancePoint,
      "leads" | "otherConversations" | "purchases" | "spend"
    >
  >

/** Lines drawn next to the conversations line, each only when some day of the range has a count. */
const EXTRA_LINES = [
  {
    key: "leads",
    labelKey: "adsReferralStats.leads",
    color: "var(--color-amber-500)",
  },
  {
    key: "purchases",
    labelKey: "adsReferralStats.purchases",
    color: "var(--color-violet-500)",
  },
  {
    key: "otherConversations",
    labelKey: "ads.overview.otherAds",
    color: "var(--color-sky-500)",
  },
] as const

/**
 * Spend as bars on the left axis, conversations from ads as a line on the right
 * axis, one point per day; leads, purchases and the conversations of other ads
 * are lines on the same axis once any day has some. Without a `currency` there
 * is no spend: only the lines, on a left axis.
 */
export function AdsDailyChart({
  currency,
  points,
}: {
  currency?: string
  points: readonly ChartPoint[]
}) {
  const t = useTranslations()
  const locale = useLocale()
  const extraLines = EXTRA_LINES.filter((line) =>
    points.some((point) => (point[line.key] ?? 0) > 0),
  )
  const config: ChartConfig = {
    ...(currency
      ? {
          spend: {
            label: t("ads.overview.chart.spend", { currency }),
            color: "var(--color-blue-500)",
          },
        }
      : {}),
    conversations: {
      label: t(
        currency
          ? "ads.overview.chart.conversations"
          : "ads.performance.metrics.conversations",
      ),
      color: "var(--color-emerald-600)",
    },
    ...Object.fromEntries(
      extraLines.map((line) => [
        line.key,
        { label: t(line.labelKey), color: line.color },
      ]),
    ),
  }
  const dayLabel = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "numeric",
  })
  const formatDay = (date: string) => dayLabel.format(parseLocalDateKey(date))
  const first = points[0]?.date
  const last = points.at(-1)?.date

  return (
    <ChartContainer
      aria-label={
        first && last
          ? t("ads.overview.chart.description", {
              from: formatDay(first),
              to: formatDay(last),
            })
          : undefined
      }
      className="aspect-auto h-60 w-full"
      config={config}
      role="img"
    >
      <ComposedChart data={[...points]}>
        <CartesianGrid vertical={false} />
        <XAxis
          axisLine={false}
          dataKey="date"
          minTickGap={24}
          tickFormatter={formatDay}
          tickLine={false}
        />
        {currency ? (
          <YAxis
            axisLine={false}
            tickFormatter={(value: number) =>
              formatCompactNumber(value, locale)
            }
            tickLine={false}
            width={64}
            yAxisId={SPEND_AXIS}
          />
        ) : null}
        <YAxis
          allowDecimals={false}
          axisLine={false}
          orientation={currency ? "right" : "left"}
          tickLine={false}
          width={40}
          yAxisId={CONVERSATIONS_AXIS}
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
                    {currency && name === SPEND_AXIS
                      ? formatMoney(locale, Number(value), currency)
                      : formatCount(locale, Number(value))}
                  </span>
                </div>
              )}
              labelFormatter={(label) => formatDay(String(label))}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {currency ? (
          <Bar
            dataKey="spend"
            fill="var(--color-spend)"
            fillOpacity={0.8}
            radius={2}
            yAxisId={SPEND_AXIS}
          />
        ) : null}
        <Line
          dataKey="conversations"
          dot={points.length <= MAX_DOTTED_DAYS}
          stroke="var(--color-conversations)"
          strokeWidth={2}
          type="monotone"
          yAxisId={CONVERSATIONS_AXIS}
        />
        {extraLines.map((line) => (
          <Line
            dataKey={line.key}
            dot={points.length <= MAX_DOTTED_DAYS}
            key={line.key}
            stroke={`var(--color-${line.key})`}
            strokeWidth={2}
            type="monotone"
            yAxisId={CONVERSATIONS_AXIS}
          />
        ))}
      </ComposedChart>
    </ChartContainer>
  )
}

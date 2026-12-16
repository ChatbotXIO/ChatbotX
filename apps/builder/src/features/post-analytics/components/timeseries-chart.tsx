"use client"

import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@chatbotx.io/ui/components/ui/chart"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useLocale, useTranslations } from "next-intl"
import { useMemo } from "react"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { formatCount, formatGain } from "../lib/analytics-format"
import { type MergedSeries, OTHER_SERIES_KEY } from "../lib/series"

/**
 * Lines compared with each other: told apart on both themes, also by a
 * color-blind reader. The theme's own chart colors may be shades of one hue.
 */
const SERIES_COLORS = ["#338ced", "#a16207", "#6a4ce2", "#0e9f9a", "#eb6263"]
const SINGLE_SERIES_COLOR = "var(--chart-1)"
const OTHER_COLOR = "var(--muted-foreground)"
const CHART_HEIGHT_CLASS = "h-64 w-full"

const colorOf = (keys: readonly string[], index: number): string => {
  if (keys.length === 1) {
    return SINGLE_SERIES_COLOR
  }
  return keys[index] === OTHER_SERIES_KEY
    ? OTHER_COLOR
    : (SERIES_COLORS[index] ?? OTHER_COLOR)
}
/** Every second line is dashed, in the chart and in its legend. */
const isDashed = (index: number): boolean => index % 2 === 1

const toLocalDate = (day: string): Date => new Date(`${day}T00:00:00`)

export const ChartSkeleton = () => <Skeleton className={CHART_HEIGHT_CLASS} />

/**
 * The per-day gain as an area chart. The same numbers are available as a table
 * (`DailyGainTable`), the chart itself carries a text summary.
 */
export const DailyGainChart = ({
  labelOf,
  merged,
  summary,
}: {
  labelOf: (key: string) => string
  merged: MergedSeries
  /** A sentence with the metric, range and total, read in place of the picture. */
  summary: string
}) => {
  const locale = useLocale()
  const config = useMemo<ChartConfig>(
    () =>
      Object.fromEntries(
        merged.keys.map((key, index) => [
          key,
          { color: colorOf(merged.keys, index), label: labelOf(key) },
        ]),
      ),
    [labelOf, merged.keys],
  )
  const dayFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }),
    [locale],
  )

  return (
    <div aria-label={summary} role="img">
      <ChartContainer className={CHART_HEIGHT_CLASS} config={config}>
        <AreaChart data={merged.rows}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="day"
            minTickGap={28}
            tickFormatter={(day: string) => dayFormat.format(toLocalDate(day))}
            tickMargin={8}
          />
          <YAxis
            allowDecimals={false}
            tickFormatter={(value: number) => formatCount(value, locale)}
            width="auto"
          />
          {merged.keys.map((key, index) => (
            <Area
              dataKey={key}
              fill={colorOf(merged.keys, index)}
              // Filled areas of several lines would cover each other.
              fillOpacity={merged.keys.length === 1 ? 0.18 : 0}
              key={key}
              stroke={colorOf(merged.keys, index)}
              strokeDasharray={isDashed(index) ? "5 3" : undefined}
              strokeWidth={2}
              type="monotone"
            />
          ))}
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const day = payload?.[0]?.payload?.day
                  return typeof day === "string"
                    ? dayFormat.format(toLocalDate(day))
                    : ""
                }}
              />
            }
          />
        </AreaChart>
      </ChartContainer>
      {merged.keys.length > 1 ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {merged.keys.map((key, index) => (
            <li className="flex items-center gap-1.5" key={key}>
              <span
                aria-hidden="true"
                className={cn(
                  "inline-block w-5 border-t-2",
                  isDashed(index) && "border-dashed",
                )}
                style={{ borderColor: colorOf(merged.keys, index) }}
              />
              {labelOf(key)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** The chart's numbers: one row per day, one column per series. */
export const DailyGainTable = ({
  caption,
  labelOf,
  merged,
}: {
  caption: string
  labelOf: (key: string) => string
  merged: MergedSeries
}) => {
  const t = useTranslations("posts.analytics.chart")
  const locale = useLocale()
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  return (
    <div className="max-h-72 overflow-auto rounded-lg border">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t("day")}</TableHead>
            {merged.keys.map((key) => (
              <TableHead className="text-end" key={key} scope="col">
                {labelOf(key)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {merged.rows.map((row) => (
            <TableRow key={row.day}>
              <TableHead scope="row">
                {dayFormat.format(toLocalDate(row.day))}
              </TableHead>
              {merged.keys.map((key) => (
                <TableCell className="text-end tabular-nums" key={key}>
                  {formatGain(Number(row[key] ?? 0), locale)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

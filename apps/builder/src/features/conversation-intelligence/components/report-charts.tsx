"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  ChartContainer,
  ChartLegend,
  ChartTooltip,
  ChartTooltipContent,
} from "@chatbotx.io/ui/components/ui/chart"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { reportLabel } from "./report-labels"

export const sentimentColors = new Map([
  ["UNKNOWN", "var(--muted-foreground)"],
  ["NEGATIVE", "var(--destructive)"],
  ["NEUTRAL", "var(--color-violet-500)"],
  ["POSITIVE", "var(--color-emerald-600)"],
  ["MIXED", "var(--color-pink-500)"],
])

export const outcomeColors = new Map([
  ["UNKNOWN", "var(--muted-foreground)"],
  ["RESOLVED", "var(--color-emerald-600)"],
  ["UNRESOLVED", "var(--destructive)"],
  ["WAITING_CUSTOMER", "var(--color-amber-500)"],
  ["WAITING_BUSINESS", "var(--chart-2)"],
  ["PARTIALLY_RESOLVED", "var(--color-violet-500)"],
  ["ABANDONED", "var(--color-pink-500)"],
])

type Row = { label: string; series: string | null; value: number | null }
export function ReportTrend({
  days,
  rows,
  sentimentTrend,
  colors = sentimentColors,
}: {
  days: string[]
  rows: Row[]
  sentimentTrend: boolean
  colors?: Map<string, string>
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const locale = useLocale()
  const series = sentimentTrend
    ? [...colors]
    : [["rate", "var(--chart-2)"] as const]
  const groups = Map.groupBy(rows, (row) => row.label)
  const points = days.map((day) => {
    const values = new Map(
      groups.get(day)?.map((row) => [row.series ?? "rate", row.value]),
    )
    return {
      day,
      ...Object.fromEntries(
        series.map(([key]) => [
          key,
          values.get(key) ?? (sentimentTrend ? 0 : null),
        ]),
      ),
    }
  })
  // Sentiments with no conversation in the range would draw flat lines on top
  // of each other along zero; leave them out (the legend follows). Each line
  // also gets its own dash pattern so crossing lines stay apart.
  const drawn = sentimentTrend
    ? series.filter(([key]) =>
        points.some((point) => Number(point[key as keyof typeof point]) > 0),
      )
    : series
  const date = (day: string, full = false) =>
    format.dateTime(new Date(day), {
      day: "numeric",
      month: "short",
      year: full ? "numeric" : undefined,
      timeZone: "UTC",
    })
  const percent = (value: number) =>
    format.number(value / 100, { style: "percent", maximumFractionDigits: 1 })
  return (
    <div className="px-4">
      <ChartContainer config={{}}>
        <LineChart data={points}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="day"
            minTickGap={16}
            tickFormatter={(day) => date(day)}
          />
          <YAxis
            allowDecimals={false}
            domain={sentimentTrend ? undefined : [0, 100]}
            tickFormatter={sentimentTrend ? undefined : percent}
            width="auto"
          />
          {(drawn.length ? drawn : series).map(([key, color], index) => (
            <Line
              dataKey={key}
              dot={{ r: 2 }}
              isAnimationActive={false}
              key={key}
              name={
                sentimentTrend ? reportLabel(t, "B2", key) : t("reports.O2")
              }
              stroke={color}
              strokeDasharray={["", "6 3", "2 3", "8 3 2 3"][index % 4]}
              strokeWidth={2}
            />
          ))}
          {sentimentTrend && <ChartLegend />}
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatter={
                  sentimentTrend
                    ? undefined
                    : (value, name) => (
                        <span>
                          {name} · {percent(Number(value))}
                        </span>
                      )
                }
                labelFormatter={(day) => date(String(day), true)}
                locale={locale}
              />
            }
          />
        </LineChart>
      </ChartContainer>
    </div>
  )
}

// Keep large intent lists scrollable while limiting the number of mounted bars.
export function RankedIssues({
  rows,
  expanded,
}: {
  rows: Row[]
  expanded: boolean
}) {
  const [limit, setLimit] = useState(50)
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const max = rows[0]?.value || 1
  return (
    <div
      className={
        expanded
          ? "max-h-[50dvh] overflow-y-auto px-4"
          : "max-h-56 overflow-y-auto px-4"
      }
    >
      <ol className="space-y-2 text-xs">
        {rows.slice(0, limit).map((row) => (
          <li
            className="grid grid-cols-[minmax(0,2fr)_3fr_auto] items-center gap-2"
            key={row.label}
          >
            <span className="text-end [overflow-wrap:anywhere]">
              {row.label}
            </span>
            <div
              className="h-3 rounded-sm bg-chart-1"
              style={{ width: `${(100 * (row.value ?? 0)) / max}%` }}
            />
            <span className="tabular-nums">
              {format.number(row.value ?? 0)}
            </span>
          </li>
        ))}
      </ol>
      {limit < rows.length && (
        <Button onClick={() => setLimit(limit + 50)} variant="link">
          {t("loadMore")}
        </Button>
      )}
    </div>
  )
}

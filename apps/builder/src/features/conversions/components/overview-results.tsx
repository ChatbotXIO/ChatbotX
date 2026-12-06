"use client"

import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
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
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import type { z } from "zod"
import { eventLabelKey, sourceLabelKey } from "../lib/labels"
import type { conversionsOverviewResponse } from "../schema/overview"

type Overview = z.infer<typeof conversionsOverviewResponse>
type Totals = Overview["totals"]

/** Share of terminal events that failed, 0 when nothing was attempted. */
const failureRate = (counts: Totals["counts"]): number => {
  const attempted = (counts.sent ?? 0) + (counts.failed ?? 0)
  return attempted === 0 ? 0 : (counts.failed ?? 0) / attempted
}

function Delta({ current, previous }: { current: number; previous: number }) {
  const t = useTranslations()
  const format = useFormatter()
  if (previous === 0 || current === previous) {
    return null
  }
  const change = (current - previous) / previous
  const Icon = change > 0 ? ArrowUpIcon : ArrowDownIcon
  return (
    <span
      className="flex items-center gap-0.5 text-muted-foreground text-xs"
      title={t("conversions.overview.results.vsPrevious")}
    >
      <Icon aria-hidden="true" className="size-3" />
      {format.number(Math.abs(change), {
        style: "percent",
        maximumFractionDigits: 0,
      })}
    </span>
  )
}

function StatCard({
  label,
  children,
  delta,
  link,
}: {
  label: string
  children: React.ReactNode
  delta?: React.ReactNode
  /** Where the figure's events are listed. */
  link?: { href: string; label: string }
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border bg-card p-4">
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className="font-semibold text-2xl tabular-nums">{children}</span>
      {delta}
      {link ? (
        <Link
          className="w-fit text-primary text-xs underline-offset-2 hover:underline"
          href={link.href}
        >
          {link.label}
        </Link>
      ) : null}
    </div>
  )
}

type EventLinks = { all: string; failed: string }

export function ResultsCards({
  overview,
  eventLinks,
}: {
  overview: Overview
  /** The Events page with this view's period, platform and destination already chosen. */
  eventLinks: EventLinks
}) {
  const t = useTranslations()
  const format = useFormatter()
  const { totals, previousTotals } = overview
  const sent = totals.counts.sent ?? 0
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      <StatCard
        delta={
          <Delta current={sent} previous={previousTotals.counts.sent ?? 0} />
        }
        label={t("conversions.overview.results.sent")}
        link={{
          href: eventLinks.all,
          label: t("conversions.events.viewAll"),
        }}
      >
        {format.number(sent)}
      </StatCard>
      <StatCard
        label={t("conversions.overview.results.failed")}
        link={{
          href: eventLinks.failed,
          label: t("conversions.fix.viewEvents"),
        }}
      >
        {format.number(totals.counts.failed ?? 0)}
        <span className="ms-2 font-normal text-muted-foreground text-sm">
          {format.number(failureRate(totals.counts), {
            style: "percent",
            maximumFractionDigits: 1,
          })}
        </span>
      </StatCard>
      <StatCard
        delta={
          <Delta
            current={totals.purchases}
            previous={previousTotals.purchases}
          />
        }
        label={t("conversions.overview.results.purchases")}
      >
        {format.number(totals.purchases)}
      </StatCard>
      <StatCard
        delta={<Delta current={totals.leads} previous={previousTotals.leads} />}
        label={t("conversions.overview.results.leads")}
      >
        {format.number(totals.leads)}
      </StatCard>
      <StatCard label={t("conversions.overview.results.value")}>
        {totals.values.length === 0 ? (
          "—"
        ) : (
          <span className="flex flex-col text-lg">
            {totals.values.map(({ currency, value }) => (
              <span key={currency}>
                {format.number(Number(value), { style: "currency", currency })}
              </span>
            ))}
          </span>
        )}
      </StatCard>
    </div>
  )
}

/** Daily sent and failed, stacked; failed wears the reserved critical colour. */
export function DailyChart({ series }: { series: Overview["series"] }) {
  const t = useTranslations()
  const config = {
    sent: {
      label: t("conversions.overview.results.sent"),
      color: "var(--color-chart-1)",
    },
    failed: {
      label: t("conversions.overview.results.failed"),
      color: "var(--color-destructive)",
    },
  } satisfies ChartConfig
  const data = series.map(({ date, counts }) => ({
    date,
    sent: counts.sent ?? 0,
    failed: counts.failed ?? 0,
  }))
  const hasEvents = data.some((day) => day.sent > 0 || day.failed > 0)
  return (
    <div className="rounded-xl border bg-card p-4">
      <h3 className="mb-3 font-medium text-sm">
        {t("conversions.overview.results.daily")}
      </h3>
      {hasEvents ? (
        <ChartContainer className="aspect-auto h-64 w-full" config={config}>
          <BarChart data={data}>
            <CartesianGrid vertical={false} />
            <XAxis axisLine={false} dataKey="date" tickLine={false} />
            <YAxis
              allowDecimals={false}
              axisLine={false}
              tickLine={false}
              width={36}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <ChartLegend content={<ChartLegendContent />} />
            <Bar
              dataKey="sent"
              fill="var(--color-sent)"
              stackId="events"
              stroke="var(--color-card)"
              strokeWidth={2}
            />
            <Bar
              dataKey="failed"
              fill="var(--color-failed)"
              radius={[4, 4, 0, 0]}
              stackId="events"
              stroke="var(--color-card)"
              strokeWidth={2}
            />
          </BarChart>
        </ChartContainer>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("conversions.overview.results.noEvents")}
        </p>
      )}
    </div>
  )
}

type Breakdown = { label: string; counts: Totals["counts"] }

function BreakdownTable({ title, rows }: { title: string; rows: Breakdown[] }) {
  const t = useTranslations()
  const format = useFormatter()
  if (rows.length === 0) {
    return null
  }
  return (
    <div className="rounded-xl border bg-card p-4">
      <h3 className="mb-2 font-medium text-sm">{title}</h3>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{title}</TableHead>
            <TableHead className="text-end">
              {t("conversions.overview.results.sent")}
            </TableHead>
            <TableHead className="text-end">
              {t("conversions.overview.results.failed")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.label}>
              <TableCell>{row.label}</TableCell>
              <TableCell className="text-end tabular-nums">
                {format.number(row.counts.sent ?? 0)}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {format.number(row.counts.failed ?? 0)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function ResultsTables({ overview }: { overview: Overview }) {
  const t = useTranslations()
  const eventRows = overview.byEvent.map(({ event, counts }) => {
    const key = eventLabelKey[event]
    return { label: key && t.has(key) ? t(key) : event, counts }
  })
  const sourceRows = overview.bySource.map(({ source, counts }) => ({
    label: t(sourceLabelKey[source]),
    counts,
  }))
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <BreakdownTable
        rows={eventRows}
        title={t("conversions.overview.results.byEvent")}
      />
      <BreakdownTable
        rows={sourceRows}
        title={t("conversions.overview.results.bySource")}
      />
    </div>
  )
}

export function ResultsSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {["a", "b", "c", "d", "e"].map((key) => (
          <Skeleton className="h-24 w-full" key={key} />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  )
}

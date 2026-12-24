"use client"

import type {
  AdsTimeReport,
  AdsTimeReportMetrics,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { InfoIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useId } from "react"
import {
  type AdsTimeNetworkColumn,
  adConversationTotal,
  bucketLabels,
  formatCloseRate,
  formatRevenue,
  isProvisional,
  NETWORK_LABELS,
  networkColumns,
  networkCount,
} from "../lib/ads-time-report"
import { formatCount } from "../lib/format-ads-metric"

type CellKind = "conversation" | "order"

type Cell = {
  id: string
  text: string | string[] | null
  kind: CellKind
  strong?: boolean
}

type Header = { id: string; label: string; help: string }

const PHONES_NOTE_KEYS = {
  perAdClick: "ads.time.table.phonesNote.perAdClick",
  perContact: "ads.time.table.phonesNote.perContact",
  perMessage: "ads.time.table.phonesNote.perMessage",
} as const satisfies Record<AdsTimeReport["phoneCountMode"], string>

const STICKY_FIRST = "sticky left-0 z-10 bg-background"
const STICKY_FIRST_TOTAL = "sticky left-0 z-10 bg-muted"

const missingReason = (
  coverage: AdsTimeReportMetrics["coverage"],
  t: ReturnType<typeof useTranslations>,
  locale: string,
): string => {
  if (coverage.complete) {
    return t("ads.time.unavailableWithNetwork")
  }
  if (!coverage.countedSince) {
    return t("ads.time.notCountedYet")
  }
  return t("ads.time.notCounted", {
    since: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
      new Date(coverage.countedSince),
    ),
  })
}

/** A value the report does not have: "-", with the reason a reader can reach by hover or keyboard. */
function MissingValue({
  coverage,
}: {
  coverage: AdsTimeReportMetrics["coverage"]
}) {
  const t = useTranslations()
  const locale = useLocale()
  const reason = missingReason(coverage, t, locale)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={reason}
            className="cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            data-missing
            type="button"
          />
        }
      >
        -
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  )
}

function CellValue({
  cell,
  metrics,
}: {
  cell: Cell
  metrics: AdsTimeReportMetrics
}) {
  if (cell.text === null) {
    const coverage =
      cell.kind === "order" ? metrics.orderCoverage : metrics.coverage
    // A null rate with a fully counted period is a division by zero, not a gap in the data.
    return cell.kind === "order" && coverage.complete ? (
      "-"
    ) : (
      <MissingValue coverage={coverage} />
    )
  }
  if (Array.isArray(cell.text)) {
    return cell.text.length === 0 ? (
      "0"
    ) : (
      <ul className="flex flex-col">
        {cell.text.map((amount) => (
          <li key={amount}>{amount}</li>
        ))}
      </ul>
    )
  }
  return cell.text
}

/** A column title with a one-line explanation, reachable by hover, focus and screen readers. */
function ColumnHeader({ header }: { header: Header }) {
  const t = useTranslations()
  const helpId = useId()
  return (
    <span className="inline-flex items-center justify-end gap-1">
      {header.label}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-describedby={helpId}
              aria-label={t("ads.time.table.helpLabel", {
                column: header.label,
              })}
              className="cursor-help rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              type="button"
            />
          }
        >
          <InfoIcon aria-hidden className="size-3.5" />
        </TooltipTrigger>
        <TooltipContent className="max-w-xs font-normal">
          {header.help}
        </TooltipContent>
      </Tooltip>
      <span className="sr-only" id={helpId}>
        {header.help}
      </span>
    </span>
  )
}

/** The cells of one row, in column order. */
function cellsOf(
  metrics: AdsTimeReportMetrics,
  networks: readonly AdsTimeNetworkColumn[],
  locale: string,
): Cell[] {
  const count = (id: string, value: number | null, kind: CellKind): Cell => ({
    id,
    text: value === null ? null : formatCount(locale, value),
    kind,
  })
  return [
    {
      ...count("adConversations", adConversationTotal(metrics), "conversation"),
      strong: true,
    },
    ...networks.map((network) =>
      count(
        `network-${network ?? "other"}`,
        networkCount(metrics, network),
        "conversation",
      ),
    ),
    count("organic", metrics.organicConversations, "conversation"),
    count("all", metrics.allConversations, "conversation"),
    count("phones", metrics.phonesFromAds, "conversation"),
    count("new", metrics.newOrders, "order"),
    count("closed", metrics.closedOrders, "order"),
    count("unknown", metrics.unknownOrders, "order"),
    {
      id: "closeRate",
      text:
        metrics.closeRate === null
          ? null
          : formatCloseRate(locale, metrics.closeRate),
      kind: "order",
    },
    {
      id: "revenue",
      text: formatRevenue(locale, metrics.revenueByCurrency),
      kind: "order",
    },
  ]
}

function Row({
  cells,
  label,
  metrics,
  total,
}: {
  cells: readonly Cell[]
  label: React.ReactNode
  metrics: AdsTimeReportMetrics
  total?: boolean
}) {
  const cellClass = cn(
    "text-right tabular-nums",
    total && "bg-muted font-medium",
  )
  return (
    <TableRow className={total ? "hover:bg-muted" : undefined}>
      <TableHead
        className={cn(
          "min-w-40 whitespace-nowrap font-medium shadow-[1px_0_0_var(--color-border)]",
          total ? STICKY_FIRST_TOTAL : STICKY_FIRST,
        )}
        scope="row"
      >
        {label}
      </TableHead>
      {cells.map((cell) => (
        <TableCell
          className={cn(cellClass, cell.strong && "font-bold")}
          key={cell.id}
        >
          <CellValue cell={cell} metrics={metrics} />
        </TableCell>
      ))}
    </TableRow>
  )
}

/**
 * The buckets newest first, with the total row pinned to the bottom of the
 * scrolling area and the time column pinned to the left. One conversation
 * column per network that has data; revenue is one line per currency.
 */
export function AdsTimeTable({
  bucket,
  report,
}: {
  bucket: "day" | "hour"
  report: AdsTimeReport
}) {
  const t = useTranslations()
  const locale = useLocale()
  const networks = networkColumns(report)
  const labels = bucketLabels(report.buckets, {
    bucket,
    locale,
    timezone: report.timezone,
  })
  const rows = report.buckets
    .map((item, index) => ({ item, label: labels[index] ?? item.start }))
    .reverse()
  const headers: Header[] = [
    {
      id: "adConversations",
      label: t("ads.time.table.adConversations"),
      help: t("ads.time.table.help.adConversations"),
    },
    ...networks.map((network) => ({
      id: `network-${network ?? "other"}`,
      label: t("ads.time.table.networkConversations", {
        network: network ? NETWORK_LABELS[network] : t("ads.time.networkOther"),
      }),
      help: t("ads.time.table.help.network"),
    })),
    {
      id: "organic",
      label: t("ads.time.table.organic"),
      help: t("ads.time.table.help.organic"),
    },
    {
      id: "all",
      label: t("ads.time.table.allConversations"),
      help: t("ads.time.table.help.all"),
    },
    {
      id: "phones",
      label: t("ads.time.table.phones"),
      help: t("ads.time.table.help.phones"),
    },
    {
      id: "new",
      label: t("ads.time.table.newOrders"),
      help: t("ads.time.table.help.newOrders"),
    },
    {
      id: "closed",
      label: t("ads.time.table.closedOrders"),
      help: t("ads.time.table.help.closed"),
    },
    {
      id: "unknown",
      label: t("ads.time.table.unknownOrders"),
      help: t("ads.time.table.help.unknown"),
    },
    {
      id: "closeRate",
      label: t("ads.time.table.closeRate"),
      help: t("ads.time.table.help.closeRate"),
    },
    {
      id: "revenue",
      label: t("ads.time.table.revenue"),
      help: t("ads.time.table.help.revenue"),
    },
  ]

  return (
    <div className="flex flex-col gap-2">
      <section
        aria-label={t("ads.time.table.caption")}
        className="max-h-[32rem] overflow-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="ads-time-table"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
        tabIndex={0}
      >
        <table className="w-full caption-bottom text-sm">
          <caption className="sr-only">{t("ads.time.table.caption")}</caption>
          <TableHeader className="sticky top-0 z-20 bg-background shadow-[0_1px_0_var(--color-border)]">
            <TableRow>
              <TableHead className={cn(STICKY_FIRST, "z-30")} scope="col">
                {t("ads.time.table.time")}
              </TableHead>
              {headers.map((header) => (
                <TableHead
                  className="min-w-28 whitespace-normal text-right"
                  key={header.id}
                  scope="col"
                >
                  <ColumnHeader header={header} />
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ item, label }) => (
              <Row
                cells={cellsOf(item, networks, locale)}
                key={item.start}
                label={
                  <span className="flex items-center gap-2">
                    {label}
                    {isProvisional(item, report.provisionalSince) ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Badge
                              className="cursor-help font-normal"
                              tabIndex={0}
                              variant="outline"
                            />
                          }
                        >
                          {t("ads.time.provisional")}
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs">
                          {t("ads.time.provisionalHint")}
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                  </span>
                }
                metrics={item}
              />
            ))}
          </TableBody>
          <tfoot className="sticky bottom-0 z-20 shadow-[0_-1px_0_var(--color-border)]">
            <Row
              cells={cellsOf(report.totals, networks, locale)}
              label={t("ads.time.table.total")}
              metrics={report.totals}
              total
            />
          </tfoot>
        </table>
      </section>
      <p className="text-muted-foreground text-xs">
        {t(PHONES_NOTE_KEYS[report.phoneCountMode])}
      </p>
    </div>
  )
}

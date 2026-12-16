"use client"

import type {
  AdPerformanceRow,
  AdReportSortKey,
  ReadyAdPerformanceReport,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { DropdownMenuItem } from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import {
  AD_METRICS,
  type AdMetricKey,
  formatAdMetric,
  formatCount,
} from "../lib/format-ads-metric"
import { AdRowMenu, type ChannelRowAction } from "./ads-row-menu"

type RowStatus = AdPerformanceRow["status"]
type SortDirection = "asc" | "desc"

const FACEBOOK_CELL = "bg-blue-50 dark:bg-blue-950"
const METRIC_KEYS = Object.keys(AD_METRICS) as AdMetricKey[]
const FACEBOOK_METRIC_COUNT = METRIC_KEYS.filter(
  (key) => AD_METRICS[key].source === "facebook",
).length
const CONVERSATION_COLUMN_COUNT = METRIC_KEYS.length - FACEBOOK_METRIC_COUNT

export const STATUS_DISPLAY = {
  active: { labelKey: "ads.performance.status.active", dot: "bg-green-600" },
  paused: { labelKey: "ads.performance.status.paused", dot: "bg-zinc-400" },
  inReview: {
    labelKey: "ads.performance.status.inReview",
    dot: "bg-amber-500",
  },
  rejected: { labelKey: "ads.performance.status.rejected", dot: "bg-red-600" },
  withIssues: {
    labelKey: "ads.performance.status.withIssues",
    dot: "bg-amber-500",
  },
  archived: { labelKey: "ads.performance.status.archived", dot: "bg-zinc-400" },
  deleted: { labelKey: "ads.performance.status.deleted", dot: "bg-red-600" },
  unknown: { labelKey: "ads.performance.status.unknown", dot: "bg-zinc-400" },
} as const satisfies Record<RowStatus, { labelKey: string; dot: string }>

const ARIA_SORT = {
  asc: "ascending",
  desc: "descending",
} as const satisfies Record<SortDirection, string>

const SORT_ICON = { asc: ArrowUpIcon, desc: ArrowDownIcon } as const

const adsManagerUrl = (adAccountId: string, adId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${adAccountId.replace("act_", "")}&selected_ad_ids=${adId}`

function SortableHead({
  className,
  label,
  onSort,
  sort,
  sortKey,
}: {
  className?: string
  label: string
  onSort: (key: AdReportSortKey) => void
  sort: { key: AdReportSortKey; direction: SortDirection }
  sortKey: AdReportSortKey
}) {
  const active = sort.key === sortKey
  const Icon = active ? SORT_ICON[sort.direction] : ArrowUpDownIcon
  return (
    <TableHead
      aria-sort={active ? ARIA_SORT[sort.direction] : "none"}
      className={className}
      scope="col"
    >
      <button
        className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onSort(sortKey)}
        type="button"
      >
        {label}
        <Icon
          aria-hidden="true"
          className={cn("size-3.5", !active && "opacity-40")}
        />
      </button>
    </TableHead>
  )
}

/** The "Statistics by ad ID" table: Facebook columns on a blue surface, ours neutral, one pinned row for conversations without an ad id. */
export function AdsPerformanceTable({
  broadcastAction,
  inboxes,
  noMatch,
  onRetarget,
  onSort,
  range,
  report,
  sort,
  workspaceId,
}: {
  /** The channel action to offer in the row menu; absent when the member cannot use it. */
  broadcastAction?: ChannelRowAction
  /** The inboxes selected in the Inbox filter: a channel action only targets these. */
  inboxes: readonly AdsInboxOption[]
  /** Shown in place of the rows when the filters match nothing. */
  noMatch: React.ReactNode
  /** Offered when Retarget can run; absent otherwise. */
  onRetarget?: (row: AdPerformanceRow) => void
  onSort: (key: AdReportSortKey) => void
  range: { from: string; to: string }
  report: ReadyAdPerformanceReport
  sort: { key: AdReportSortKey; direction: SortDirection }
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const context = { locale, currency: report.currency }
  // A report over several ad accounts has no single account: each row names its own.
  const showAccount = !report.adAccount
  // The ad id, name and status columns come from Facebook too, plus the ad account when the report sums several.
  const facebookColumns = 3 + FACEBOOK_METRIC_COUNT + (showAccount ? 1 : 0)
  const totalColumns = facebookColumns + CONVERSATION_COLUMN_COUNT + 1
  const accountNames = new Map(
    (report.adAccounts ?? []).map((account) => [account.id, account.name]),
  )
  const adAccountIdOf = (row: AdPerformanceRow) =>
    row.adAccountId ?? report.adAccount?.id ?? ""

  return (
    <Table>
      <caption className="sr-only">
        {t("ads.performance.table.caption", {
          count: report.totalCount,
          account:
            report.adAccount?.name ?? report.adAccount?.id ?? report.currency,
        })}
      </caption>
      <TableHeader>
        <TableRow>
          <TableHead
            className={cn("text-center text-foreground", FACEBOOK_CELL)}
            colSpan={facebookColumns}
            scope="colgroup"
          >
            {t("ads.overview.groups.facebook")}
          </TableHead>
          <TableHead
            className="text-center text-foreground"
            colSpan={CONVERSATION_COLUMN_COUNT}
            scope="colgroup"
          >
            {t("ads.overview.groups.conversations")}
          </TableHead>
          <TableHead />
        </TableRow>
        <TableRow>
          <TableHead className={FACEBOOK_CELL} scope="col">
            {t("ads.performance.table.adId")}
          </TableHead>
          <SortableHead
            className={cn(
              "sticky left-0 z-10 min-w-48 shadow-[1px_0_0_var(--color-border)]",
              FACEBOOK_CELL,
            )}
            label={t("ads.performance.table.name")}
            onSort={onSort}
            sort={sort}
            sortKey="name"
          />
          <SortableHead
            className={FACEBOOK_CELL}
            label={t("ads.performance.table.status")}
            onSort={onSort}
            sort={sort}
            sortKey="status"
          />
          {showAccount ? (
            <TableHead className={FACEBOOK_CELL} scope="col">
              {t("ads.performance.table.account")}
            </TableHead>
          ) : null}
          {METRIC_KEYS.map((key) => (
            <SortableHead
              className={cn(
                "text-right",
                AD_METRICS[key].source === "facebook" && FACEBOOK_CELL,
              )}
              key={key}
              label={t(AD_METRICS[key].labelKey)}
              onSort={onSort}
              sort={sort}
              sortKey={key}
            />
          ))}
          <TableHead scope="col">
            <span className="sr-only">
              {t("ads.performance.table.actions")}
            </span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {report.rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={totalColumns}>{noMatch}</TableCell>
          </TableRow>
        ) : null}
        {report.rows.map((row) => {
          const status = STATUS_DISPLAY[row.status]
          return (
            <TableRow
              className={cn(!row.hadDelivery && "text-muted-foreground")}
              key={row.adId}
            >
              <TableCell className={FACEBOOK_CELL}>
                <a
                  aria-label={t("ads.performance.rowActions.openAdAria", {
                    id: row.adId,
                  })}
                  className="text-primary hover:underline"
                  href={adsManagerUrl(adAccountIdOf(row), row.adId)}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {row.adId}
                </a>
              </TableCell>
              <TableCell
                className={cn(
                  "sticky left-0 z-10 max-w-64 shadow-[1px_0_0_var(--color-border)]",
                  FACEBOOK_CELL,
                )}
              >
                <span
                  className="block truncate font-medium"
                  title={row.adName ?? undefined}
                >
                  {row.adName ?? row.adId}
                </span>
                <span className="block truncate text-muted-foreground text-xs">
                  {[row.campaignName, row.adSetName]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </TableCell>
              <TableCell className={FACEBOOK_CELL}>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={cn("size-2 rounded-full", status.dot)}
                  />
                  {t(status.labelKey)}
                </span>
              </TableCell>
              {showAccount ? (
                <TableCell className={cn("max-w-48", FACEBOOK_CELL)}>
                  <span
                    className="block truncate"
                    title={accountNames.get(row.adAccountId ?? "") ?? undefined}
                  >
                    {accountNames.get(row.adAccountId ?? "") ?? row.adAccountId}
                  </span>
                </TableCell>
              ) : null}
              {METRIC_KEYS.map((key) => (
                <TableCell
                  className={cn(
                    "text-right tabular-nums",
                    AD_METRICS[key].source === "facebook" && FACEBOOK_CELL,
                  )}
                  key={key}
                >
                  {formatAdMetric(key, row[key], context)}
                </TableCell>
              ))}
              <TableCell>
                <AdRowMenu
                  adId={row.adId}
                  broadcastAction={broadcastAction}
                  inboxes={inboxes}
                  name={row.adName ?? row.adId}
                  onRetarget={onRetarget && (() => onRetarget(row))}
                  range={range}
                  workspaceId={workspaceId}
                >
                  <DropdownMenuItem
                    render={
                      <a
                        href={adsManagerUrl(adAccountIdOf(row), row.adId)}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        {t("ads.performance.rowActions.viewOnMeta")}
                      </a>
                    }
                  />
                </AdRowMenu>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
      <TableFooter>
        <TableRow className="bg-muted/60 font-semibold">
          <TableCell className="sticky left-0 z-10 bg-muted" colSpan={2}>
            {t("ads.performance.table.unattributed")}
          </TableCell>
          <TableCell
            className="font-normal text-muted-foreground text-xs"
            colSpan={facebookColumns - 2}
          >
            {t("ads.performance.table.unattributedHint")}
          </TableCell>
          <TableCell className="text-right tabular-nums">
            {formatCount(locale, report.unattributed.conversations)}
          </TableCell>
          <TableCell colSpan={CONVERSATION_COLUMN_COUNT} />
        </TableRow>
      </TableFooter>
    </Table>
  )
}

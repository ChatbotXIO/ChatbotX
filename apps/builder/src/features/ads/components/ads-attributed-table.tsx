"use client"

import {
  type AttributedAdsRow,
  type AttributedAdsSortKey,
  MONEY_SORT_KEYS,
  type ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { SiGoogleads, SiMeta, SiTiktok } from "@icons-pack/react-simple-icons"
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { formatCurrencyValue } from "@/features/integration-google-ads/lib/stats-format"
import {
  type AttributedAdsTotals,
  formatCtr,
  hasNetworkTotal,
  type MissingNetworkReason,
  missingNetworkReason,
  NETWORK_COLUMNS,
  type NetworkColumn,
  OWN_COLUMNS,
  type OwnColumn,
  type RowNameParts,
  rowNameParts,
} from "../lib/ads-attributed-report"
import { formatCloseRate, NETWORK_LABELS } from "../lib/ads-time-report"
import { formatCount, formatMoney } from "../lib/format-ads-metric"
import {
  ColumnHelp,
  MissingValue,
  notCountedReason,
  STICKY_FIRST,
  STICKY_FIRST_TOTAL,
} from "./ads-report-table-parts"

type Translate = ReturnType<typeof useTranslations>
type Sort = { key: AttributedAdsSortKey; direction: "asc" | "desc" }

/** The name column's width, on its header too: with no rows it must not collapse. */
const NAME_COLUMN_WIDTH =
  "w-44 min-w-44 max-w-44 sm:w-64 sm:min-w-56 sm:max-w-64"

/** Network cells sit on blue, ours on the page colour (the Beta and Pancake agree). */
const NETWORK_CELL = "bg-blue-50 dark:bg-blue-950"
const NETWORK_ICONS = {
  meta: SiMeta,
  google: SiGoogleads,
  tiktok: SiTiktok,
} as const satisfies Record<ContactActivityAdProvider, unknown>
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const
const SORT_ICON = { asc: ArrowUpIcon, desc: ArrowDownIcon } as const

/** A cell: text, one line per currency, or no value with the reason. */
type CellValue =
  | { kind: "text"; text: string }
  | { kind: "lines"; lines: string[] }
  | { kind: "missing"; reason: string }
  | { kind: "dash" }

function Value({ value }: { value: CellValue }) {
  switch (value.kind) {
    case "text":
      return value.text
    case "dash":
      return "-"
    case "missing":
      return <MissingValue reason={value.reason} />
    default:
      // No revenue in any currency: not applicable, a dash like the close rate's.
      return value.lines.length === 0 ? (
        "-"
      ) : (
        <ul className="flex flex-col">
          {value.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )
  }
}

export const rowNameText = (parts: RowNameParts, t: Translate): string => {
  switch (parts.kind) {
    case "name":
      return parts.name
    case "unknownAd":
      return t("ads.attributed.row.unknownAd")
    case "unknownCampaign":
      return t("ads.attributed.row.unknownCampaign")
    case "googleAd":
      return t("ads.attributed.row.googleAdWithId", {
        adId: parts.adId,
        adGroupId: parts.adGroupId,
      })
    case "adId":
      return t("ads.attributed.row.adWithId", {
        network: parts.network
          ? NETWORK_LABELS[parts.network]
          : t("ads.time.networkOther"),
        id: parts.id,
      })
    default:
      return t("ads.attributed.row.campaignWithId", {
        network: parts.network
          ? NETWORK_LABELS[parts.network]
          : t("ads.time.networkOther"),
        id: parts.id,
      })
  }
}

const missingNetworkText = (reason: MissingNetworkReason, t: Translate) => {
  if (reason.kind === "noNetwork") {
    return t("ads.attributed.missing.noNetwork")
  }
  return t(`ads.attributed.missing.${reason.kind}`, {
    network: NETWORK_LABELS[reason.network],
  })
}

type Metrics = Pick<
  AttributedAdsRow,
  | "conversations"
  | "phones"
  | "newOrders"
  | "closedOrders"
  | "unknownOrders"
  | "closeRate"
  | "revenueByCurrency"
>

function ownCells(
  metrics: Metrics,
  report: ReadyAdsAttributedAds,
  t: Translate,
  locale: string,
): Record<OwnColumn, CellValue> {
  const count = (value: number | null, order: boolean): CellValue =>
    value === null
      ? {
          kind: "missing",
          reason: notCountedReason(
            order ? report.orderCoverage : report.coverage,
            t,
            locale,
          ),
        }
      : { kind: "text", text: formatCount(locale, value) }
  const ordersMissing = count(null, true)
  const closeRateCell = (rate: number | null): CellValue => {
    if (rate !== null) {
      return { kind: "text", text: formatCloseRate(locale, rate) }
    }
    // A null rate in a fully counted range is a division by zero, not a gap.
    return report.orderCoverage.complete ? { kind: "dash" } : ordersMissing
  }
  return {
    conversations: count(metrics.conversations, false),
    phones: count(metrics.phones, false),
    newOrders: count(metrics.newOrders, true),
    closedOrders: count(metrics.closedOrders, true),
    unknownOrders: count(metrics.unknownOrders, true),
    closeRate: closeRateCell(metrics.closeRate),
    revenue:
      metrics.revenueByCurrency === null
        ? ordersMissing
        : {
            kind: "lines",
            lines: metrics.revenueByCurrency.map(({ amount, currency }) =>
              formatCurrencyValue(locale, amount, currency),
            ),
          },
  }
}

function rowNetworkCells(
  row: AttributedAdsRow,
  report: ReadyAdsAttributedAds,
  t: Translate,
  locale: string,
): Record<NetworkColumn, CellValue> {
  const data = row.networkData
  if (!data) {
    const reason = missingNetworkText(
      missingNetworkReason(row, report.level, report.networkCoverage),
      t,
    )
    const missing: CellValue = { kind: "missing", reason }
    return {
      spend: missing,
      impressions: missing,
      clicks: missing,
      ctr: missing,
      cpc: missing,
      cpm: missing,
    }
  }
  const money = (value: number | null): CellValue =>
    value === null
      ? { kind: "dash" }
      : { kind: "text", text: formatMoney(locale, value, data.currency) }
  return {
    spend: money(data.spend),
    impressions: { kind: "text", text: formatCount(locale, data.impressions) },
    clicks: { kind: "text", text: formatCount(locale, data.clicks) },
    ctr:
      data.ctr === null
        ? { kind: "dash" }
        : { kind: "text", text: formatCtr(locale, data.ctr) },
    cpc: money(data.cpc),
    cpm: money(data.cpm),
  }
}

/** The network totals: one line per currency, never added across currencies; clicks, CTR and CPC only with one network picked. */
function totalNetworkCells(
  totals: AttributedAdsTotals,
  network: ContactActivityAdProvider | null,
  t: Translate,
  locale: string,
): Record<NetworkColumn, CellValue> {
  const entries = totals.networkByCurrency
  const lines = (
    column: NetworkColumn,
    format: (entry: (typeof entries)[number]) => string | null,
  ): CellValue => {
    if (!hasNetworkTotal(column, network)) {
      return {
        kind: "missing",
        reason: t("ads.attributed.missing.acrossNetworks"),
      }
    }
    if (entries.length === 0) {
      return {
        kind: "missing",
        reason: t("ads.attributed.missing.noNetworkData"),
      }
    }
    return {
      kind: "lines",
      lines: entries.map((entry) => format(entry) ?? "-"),
    }
  }
  const money = (value: number | null, currency: string) =>
    value === null ? null : formatMoney(locale, value, currency)
  return {
    spend: lines("spend", (e) => money(e.spend, e.currency)),
    impressions: lines("impressions", (e) =>
      formatCount(locale, e.impressions),
    ),
    clicks: lines("clicks", (e) => formatCount(locale, e.clicks)),
    ctr: lines("ctr", (e) =>
      e.ctr === null ? null : formatCtr(locale, e.ctr),
    ),
    cpc: lines("cpc", (e) => money(e.cpc, e.currency)),
    cpm: lines("cpm", (e) => money(e.cpm, e.currency)),
  }
}

/** A column title: sorts the whole list when it can, with its one-line help. */
function ColumnTitle({
  column,
  currencies,
  network,
  onSort,
  sort,
}: {
  column: OwnColumn | NetworkColumn
  /** The currencies an amount sort can compare in. */
  currencies: readonly string[]
  network: boolean
  onSort: (key: AttributedAdsSortKey) => void
  sort: Sort
}) {
  const t = useTranslations()
  const label = t(`ads.attributed.columns.${column}`)
  const active = sort.key === column
  // An amount sort needs a currency: with none in the report there is nothing to sort.
  const sortable = !MONEY_SORT_KEYS.has(column) || currencies.length > 0
  const Icon = active ? SORT_ICON[sort.direction] : ArrowUpDownIcon
  return (
    <TableHead
      aria-sort={active ? ARIA_SORT[sort.direction] : undefined}
      className={cn(
        "min-w-28 whitespace-normal text-right",
        network && NETWORK_CELL,
      )}
      scope="col"
    >
      <span className="inline-flex items-center justify-end gap-1">
        {sortable ? (
          <button
            className="inline-flex items-center gap-1 rounded-sm text-right hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => onSort(column)}
            type="button"
          >
            {label}
            <Icon
              aria-hidden="true"
              className={cn("size-3.5 shrink-0", !active && "opacity-40")}
            />
          </button>
        ) : (
          label
        )}
        <ColumnHelp
          help={t(`ads.attributed.help.${column}`)}
          helpLabel={t("ads.time.table.helpLabel", { column: label })}
        />
      </span>
    </TableHead>
  )
}

function NetworkBadge({
  network,
}: {
  network: ContactActivityAdProvider | null
}) {
  const t = useTranslations()
  if (!network) {
    return <span className="sr-only">{t("ads.attributed.row.noNetwork")}</span>
  }
  const Icon = NETWORK_ICONS[network]
  return (
    <span className="inline-flex shrink-0" title={NETWORK_LABELS[network]}>
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{NETWORK_LABELS[network]}</span>
    </span>
  )
}

function NameCell({
  closedOrders,
  report,
  row,
}: {
  closedOrders: CellValue
  report: ReadyAdsAttributedAds
  row: AttributedAdsRow
}) {
  const t = useTranslations()
  const name = rowNameText(rowNameParts(row, report.level), t)
  const campaign =
    report.level === "ad"
      ? rowNameText(
          rowNameParts(
            { ...row, name: row.campaignName, adKey: null },
            "campaign",
          ),
          t,
        )
      : null
  return (
    <TableHead
      className={cn(
        "whitespace-normal font-normal shadow-[1px_0_0_var(--color-border)]",
        NAME_COLUMN_WIDTH,
        STICKY_FIRST,
      )}
      scope="row"
    >
      <span className="flex items-center gap-1.5">
        <NetworkBadge network={row.network} />
        <span className="truncate font-medium" title={name}>
          {name}
        </span>
      </span>
      {campaign ? (
        <span
          className="block truncate text-muted-foreground text-xs"
          title={campaign}
        >
          {campaign}
        </span>
      ) : null}
      {/* On a phone the closed orders sit under the name: no sideways scroll to see them. */}
      <span className="flex gap-1 text-xs sm:hidden">
        {t("ads.attributed.columns.closedOrders")}:
        <span className="font-medium tabular-nums">
          <Value value={closedOrders} />
        </span>
      </span>
    </TableHead>
  )
}

/**
 * The Ads report table: the name pinned on the left, our columns on white
 * and the network's on blue under their group headers, the totals of every
 * matching row pinned to the bottom. Every header sorts the whole list on
 * the server.
 */
export function AdsAttributedTable({
  currencies,
  network,
  noRows,
  onSort,
  renderMenu,
  report,
  sort,
}: {
  currencies: readonly string[]
  /** The network picked in the filter; null for all. */
  network: ContactActivityAdProvider | null
  /** Shown in place of the rows when nothing matches. */
  noRows: React.ReactNode
  onSort: (key: AttributedAdsSortKey) => void
  /** The row's "..." menu; null when it has no action. Absent = no menu column. */
  renderMenu?: (row: AttributedAdsRow) => React.ReactNode
  report: ReadyAdsAttributedAds
  sort: Sort
}) {
  const t = useTranslations()
  const locale = useLocale()
  const columnCount =
    1 + OWN_COLUMNS.length + NETWORK_COLUMNS.length + (renderMenu ? 1 : 0)
  const totalOwn = ownCells(report.totals, report, t, locale)
  const totalNetwork = totalNetworkCells(report.totals, network, t, locale)

  return (
    <section
      aria-label={t("ads.attributed.caption")}
      className="max-h-[36rem] overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="ads-attributed-table"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
      tabIndex={0}
    >
      <table className="w-full caption-bottom text-sm">
        <caption className="sr-only">{t("ads.attributed.caption")}</caption>
        <TableHeader className="sticky top-0 z-20 bg-background shadow-[0_1px_0_var(--color-border)]">
          <TableRow>
            <TableHead
              className={cn(
                STICKY_FIRST,
                NAME_COLUMN_WIDTH,
                "z-30 align-bottom",
              )}
              rowSpan={2}
              scope="col"
            >
              {t("ads.attributed.columns.name")}
            </TableHead>
            <TableHead
              className="border-b text-center"
              colSpan={OWN_COLUMNS.length}
              scope="colgroup"
            >
              {t("ads.attributed.groups.own")}
            </TableHead>
            <TableHead
              className={cn("border-b text-center", NETWORK_CELL)}
              colSpan={NETWORK_COLUMNS.length}
              scope="colgroup"
            >
              {t("ads.attributed.groups.network")}
            </TableHead>
            {renderMenu ? (
              <TableHead rowSpan={2} scope="col">
                <span className="sr-only">
                  {t("ads.attributed.columns.actions")}
                </span>
              </TableHead>
            ) : null}
          </TableRow>
          <TableRow>
            {OWN_COLUMNS.map((column) => (
              <ColumnTitle
                column={column}
                currencies={currencies}
                key={column}
                network={false}
                onSort={onSort}
                sort={sort}
              />
            ))}
            {NETWORK_COLUMNS.map((column) => (
              <ColumnTitle
                column={column}
                currencies={currencies}
                key={column}
                network
                onSort={onSort}
                sort={sort}
              />
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columnCount}>{noRows}</TableCell>
            </TableRow>
          ) : null}
          {report.rows.map((row) => {
            const own = ownCells(row, report, t, locale)
            const delivery = rowNetworkCells(row, report, t, locale)
            return (
              <TableRow key={row.key}>
                <NameCell
                  closedOrders={own.closedOrders}
                  report={report}
                  row={row}
                />
                {OWN_COLUMNS.map((column) => (
                  <TableCell
                    className={cn(
                      "text-right tabular-nums",
                      column === "closedOrders" && "font-semibold",
                    )}
                    key={column}
                  >
                    <Value value={own[column]} />
                  </TableCell>
                ))}
                {NETWORK_COLUMNS.map((column) => (
                  <TableCell
                    className={cn("text-right tabular-nums", NETWORK_CELL)}
                    key={column}
                  >
                    <Value value={delivery[column]} />
                  </TableCell>
                ))}
                {renderMenu ? (
                  <TableCell className="w-10">{renderMenu(row)}</TableCell>
                ) : null}
              </TableRow>
            )
          })}
        </TableBody>
        {/* No totals under no rows: a row of zeros would read as a result. */}
        {report.rows.length === 0 ? null : (
          <tfoot className="sticky bottom-0 z-20 shadow-[0_-1px_0_var(--color-border)]">
            <TableRow className="bg-muted font-medium hover:bg-muted">
              <TableHead
                className={cn(
                  "shadow-[1px_0_0_var(--color-border)]",
                  STICKY_FIRST_TOTAL,
                )}
                scope="row"
              >
                {t("ads.time.table.total")}
                <span className="flex gap-1 font-normal text-xs sm:hidden">
                  {t("ads.attributed.columns.closedOrders")}:
                  <span className="font-medium tabular-nums">
                    <Value value={totalOwn.closedOrders} />
                  </span>
                </span>
              </TableHead>
              {OWN_COLUMNS.map((column) => (
                <TableCell className="text-right tabular-nums" key={column}>
                  <Value value={totalOwn[column]} />
                </TableCell>
              ))}
              {NETWORK_COLUMNS.map((column) => (
                <TableCell
                  className={cn("text-right tabular-nums", NETWORK_CELL)}
                  key={column}
                >
                  <Value value={totalNetwork[column]} />
                </TableCell>
              ))}
              {renderMenu ? <TableCell /> : null}
            </TableRow>
          </tfoot>
        )}
      </table>
    </section>
  )
}

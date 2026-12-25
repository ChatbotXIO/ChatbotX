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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  SiGoogleads,
  SiLine,
  SiMeta,
  SiTelegram,
  SiTiktok,
  SiZalo,
} from "@icons-pack/react-simple-icons"
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import type { AdsDrillTarget } from "../hooks/use-ads-attributed-scope"
import type { AdsEntityControls } from "../hooks/use-ads-entity-controls"
import {
  drillTargetOf,
  formatAttributedRowName,
  isPerformanceMaxRow,
} from "../lib/ads-attributed-report"
import {
  type CellContext,
  type CellValue,
  rowCell,
  totalCell,
} from "../lib/ads-column-cells"
import {
  type AdsColumnId,
  columnDef,
  columnHelpKey,
  columnLabelKey,
  sortKeyOf,
} from "../lib/ads-columns"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import { AdsEntityBulkBar, AdsEntityConfirmDialog } from "./ads-entity-bulk-bar"
import {
  AdsEntitySelectAll,
  AdsEntitySelectCell,
  AdsEntityStatusCell,
} from "./ads-entity-status-cell"
import {
  ColumnHelp,
  MissingValue,
  ReportValueLines,
  STICKY_FIRST,
  STICKY_FIRST_TOTAL,
  STICKY_LAST,
  STICKY_LAST_TOTAL,
} from "./ads-report-table-parts"

type Sort = { key: AttributedAdsSortKey; direction: "asc" | "desc" }

/** The name column's width, on its header too: with no rows it must not collapse. */
/** A pinned cell is opaque: it follows the row's hover. */
const ROW_HOVER_BG = "group-hover/row:bg-muted"
const SELECT_COLUMN = "w-10 min-w-10 max-w-10"
/** The name pins beside the selection column, not under it. */
const STICKY_AFTER_SELECT = "left-10"
const NAME_COLUMN_WIDTH =
  "w-44 min-w-44 max-w-44 sm:w-64 sm:min-w-56 sm:max-w-64"

/** Network cells sit on blue, ours on the page colour (the Beta and Pancake agree). */
const NETWORK_CELL = "bg-blue-50 dark:bg-blue-950/40"
const NETWORK_ICONS = {
  meta: SiMeta,
  google: SiGoogleads,
  tiktok: SiTiktok,
  zalo: SiZalo,
  line: SiLine,
  telegram: SiTelegram,
} as const satisfies Record<ContactActivityAdProvider, unknown>
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const
const SORT_ICON = { asc: ArrowUpIcon, desc: ArrowDownIcon } as const

const isNetworkColumn = (id: AdsColumnId) => columnDef(id).group === "network"

function Value({ value }: { value: CellValue }) {
  switch (value.kind) {
    case "text":
      return value.notes ? (
        <>
          {value.text}
          {value.notes.map((note) => (
            <small className="block text-muted-foreground text-xs" key={note}>
              {note}
            </small>
          ))}
        </>
      ) : (
        value.text
      )
    case "dash":
      return "-"
    case "missing":
      return <MissingValue reason={value.reason} />
    default:
      return <ReportValueLines lines={value.lines} />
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
  column: AdsColumnId
  /** The currencies an amount sort can compare in. */
  currencies: readonly string[]
  network: ContactActivityAdProvider | null
  onSort: (key: AttributedAdsSortKey) => void
  sort: Sort
}) {
  const t = useTranslations()
  const label = t(columnLabelKey(column))
  const sortKey = sortKeyOf(column, network)
  const active = sortKey !== null && sort.key === sortKey
  // An amount sort needs a currency: with none in the report there is nothing to sort.
  const sortable =
    sortKey !== null && (!MONEY_SORT_KEYS.has(sortKey) || currencies.length > 0)
  const Icon = active ? SORT_ICON[sort.direction] : ArrowUpDownIcon
  const helpKey = columnHelpKey(column)
  return (
    <TableHead
      aria-sort={active ? ARIA_SORT[sort.direction] : undefined}
      className={cn(
        "min-w-28 whitespace-nowrap text-right",
        isNetworkColumn(column) && NETWORK_CELL,
      )}
      data-column={column}
      scope="col"
    >
      <span className="inline-flex items-center justify-end gap-1">
        {sortable ? (
          <button
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm text-right hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => onSort(sortKey)}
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
        {helpKey ? (
          <ColumnHelp
            help={t(helpKey)}
            helpLabel={t("ads.time.table.helpLabel", { column: label })}
          />
        ) : null}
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

/** Delivery, the row's own switch and its review: three facts, read only. */
function RowStatus({ data }: { data: AttributedAdsRow["networkData"] }) {
  const t = useTranslations()
  if (!data) {
    return null
  }
  if (!(data.status || data.reviewFeedback.length > 0)) {
    return null
  }
  return (
    <span className="flex gap-x-2 whitespace-nowrap text-muted-foreground text-xs">
      {data.status ? (
        <span>
          {t("ads.attributed.status.delivery", {
            status: t(`ads.performance.status.${data.status}`),
          })}
        </span>
      ) : null}
      {data.reviewFeedback.length > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                className="cursor-help rounded-sm underline decoration-dotted focus-visible:outline-2 focus-visible:outline-ring"
                type="button"
              />
            }
          >
            {t("ads.attributed.status.review", {
              count: data.reviewFeedback.length,
            })}
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">
            <ul className="flex flex-col gap-1">
              {data.reviewFeedback.map((note) => (
                <li key={`${note.policy}:${note.message ?? ""}`}>
                  {note.message
                    ? `${note.policy}: ${note.message}`
                    : note.policy}
                </li>
              ))}
            </ul>
          </TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  )
}

/** The second line under a name: where the row sits. */
function parentLine(
  row: AttributedAdsRow,
  report: ReadyAdsAttributedAds,
  t: ReturnType<typeof useTranslations>,
): string | null {
  if (report.level === "campaign") {
    return null
  }
  const campaign = formatAttributedRowName(
    { ...row, name: row.campaignName, adKey: null, unnamedAd: null },
    "campaign",
    t,
  )
  return report.level === "ad" && row.adSetName
    ? `${row.adSetName} · ${campaign}`
    : campaign
}

function NameCell({
  first,
  onDrill,
  report,
  row,
  selectable,
}: {
  /** The first column's label and value: on a phone it sits under the name. */
  first: { label: string; value: CellValue } | null
  onDrill: (target: AdsDrillTarget) => void
  report: ReadyAdsAttributedAds
  row: AttributedAdsRow
  selectable: boolean
}) {
  const t = useTranslations()
  const name = formatAttributedRowName(row, report.level, t)
  const parent = parentLine(row, report, t)
  const target = drillTargetOf(row, report)
  return (
    <TableHead
      className={cn(
        "overflow-hidden font-normal shadow-[1px_0_0_var(--color-border)]",
        NAME_COLUMN_WIDTH,
        STICKY_FIRST,
        ROW_HOVER_BG,
        selectable && STICKY_AFTER_SELECT,
      )}
      scope="row"
    >
      <span className="flex items-center gap-1.5">
        <NetworkBadge network={row.network} />
        {target ? (
          <button
            className="truncate rounded-sm text-left font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => onDrill(target)}
            title={name}
            type="button"
          >
            {name}
          </button>
        ) : (
          <span className="truncate font-medium" title={name}>
            {name}
          </span>
        )}
      </span>
      {parent ? (
        <span
          className="block truncate text-muted-foreground text-xs"
          title={parent}
        >
          {parent}
        </span>
      ) : null}
      {report.level === "campaign" && isPerformanceMaxRow(row, report) ? (
        <span className="block truncate text-muted-foreground text-xs">
          {t("ads.attributed.row.performanceMax")}
        </span>
      ) : null}
      <RowStatus data={row.networkData} />
      {first ? (
        // On a phone the first number sits under the name: no sideways scroll to see it.
        <span className="flex gap-1 whitespace-nowrap text-xs sm:hidden">
          {first.label}:
          <span className="font-medium tabular-nums">
            <Value value={first.value} />
          </span>
        </span>
      ) : null}
    </TableHead>
  )
}

/**
 * The Ads report table: the name pinned on the left, the chosen columns ours
 * first on white and the network's on blue under their group headers, the
 * totals of every matching row pinned to the bottom. Every sortable header
 * sorts the whole list on the server.
 */
export function AdsAttributedTable({
  columns,
  currencies,
  entityControls,
  network,
  noRows,
  onDrill,
  onSort,
  renderMenu,
  report,
  sort,
}: {
  /** The visible columns, in the member's order. */
  columns: readonly AdsColumnId[]
  currencies: readonly string[]
  /** The rows' switches, selection and advice (`useAdsEntityControls`); absent = none. */
  entityControls?: AdsEntityControls
  /** The network picked in the filter; null for all. */
  network: ContactActivityAdProvider | null
  /** Shown in place of the rows when nothing matches. */
  noRows: React.ReactNode
  onDrill: (target: AdsDrillTarget) => void
  onSort: (key: AttributedAdsSortKey) => void
  /** The row's "..." menu; null when it has no action. Absent = no menu column. */
  renderMenu?: (row: AttributedAdsRow) => React.ReactNode
  report: ReadyAdsAttributedAds
  sort: Sort
}) {
  const t = useTranslations()
  const locale = useLocale()
  const context: CellContext = { report, network, t, locale }
  const ours = columns.filter((id) => !isNetworkColumn(id))
  const theirs = columns.filter(isNetworkColumn)
  const ordered = [...ours, ...theirs]
  const firstColumn = ordered[0]
  const firstOf = (value: (id: AdsColumnId) => CellValue) =>
    firstColumn
      ? { label: t(columnLabelKey(firstColumn)), value: value(firstColumn) }
      : null
  // A column exists only when some row on the page has what it holds.
  const selectable =
    entityControls !== undefined && report.rows.some(entityControls.canSwitch)
  // The On/off column only when some row has a switch, the network's advice
  // or a change's answer to show: never a column of empty cells (§5, a
  // button exists only where the network can do it).
  const controls =
    entityControls !== undefined &&
    report.rows.some(
      (row) =>
        entityControls.canSwitch(row) ||
        entityControls.adviceOf(row).length > 0 ||
        entityControls.resultOf(row) !== undefined,
    )
      ? entityControls
      : undefined
  const columnCount =
    1 +
    (selectable ? 1 : 0) +
    (controls ? 1 : 0) +
    ordered.length +
    (renderMenu ? 1 : 0)
  const totalFirst = firstOf((id) => totalCell(id, context))
  const nameOf = (row: AttributedAdsRow) =>
    formatAttributedRowName(row, report.level, t)

  return (
    <>
      {entityControls ? (
        <>
          <AdsEntityBulkBar controls={entityControls} />
          <AdsEntityConfirmDialog controls={entityControls} />
        </>
      ) : null}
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
              {selectable ? (
                <TableHead
                  className={cn(STICKY_FIRST, SELECT_COLUMN, "z-30")}
                  rowSpan={2}
                  scope="col"
                >
                  {entityControls ? (
                    <AdsEntitySelectAll
                      controls={entityControls}
                      rows={report.rows}
                    />
                  ) : null}
                </TableHead>
              ) : null}
              <TableHead
                className={cn(
                  STICKY_FIRST,
                  NAME_COLUMN_WIDTH,
                  "z-30",
                  selectable && STICKY_AFTER_SELECT,
                )}
                rowSpan={2}
                scope="col"
              >
                {t("ads.attributed.columns.name")}
              </TableHead>
              {controls ? (
                <TableHead rowSpan={2} scope="col">
                  {t("ads.entity.statusColumn")}
                </TableHead>
              ) : null}
              {ours.length > 0 ? (
                <TableHead
                  className="border-b text-center"
                  colSpan={ours.length}
                  scope="colgroup"
                >
                  {t("ads.attributed.groups.own")}
                </TableHead>
              ) : null}
              {theirs.length > 0 ? (
                <TableHead
                  className={cn("border-b text-center", NETWORK_CELL)}
                  colSpan={theirs.length}
                  scope="colgroup"
                >
                  {t("ads.attributed.groups.network")}
                </TableHead>
              ) : null}
              {renderMenu ? (
                <TableHead
                  className={cn(STICKY_LAST, "z-30")}
                  rowSpan={2}
                  scope="col"
                >
                  <span className="sr-only">
                    {t("ads.attributed.columns.actions")}
                  </span>
                </TableHead>
              ) : null}
            </TableRow>
            <TableRow>
              {ordered.map((column) => (
                <ColumnTitle
                  column={column}
                  currencies={currencies}
                  key={column}
                  network={network}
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
            {report.rows.map((row) => (
              <TableRow className="group/row" key={row.key}>
                {selectable && entityControls ? (
                  <AdsEntitySelectCell
                    controls={entityControls}
                    name={nameOf(row)}
                    row={row}
                  />
                ) : null}
                <NameCell
                  first={firstOf((id) => rowCell(id, row, context))}
                  onDrill={onDrill}
                  report={report}
                  row={row}
                  selectable={selectable}
                />
                {controls ? (
                  <AdsEntityStatusCell
                    controls={controls}
                    name={nameOf(row)}
                    row={row}
                  />
                ) : null}
                {ordered.map((column) => (
                  <TableCell
                    className={cn(
                      "text-right tabular-nums",
                      isNetworkColumn(column) && NETWORK_CELL,
                      column === "closed" && "font-semibold",
                    )}
                    key={column}
                  >
                    <Value value={rowCell(column, row, context)} />
                  </TableCell>
                ))}
                {renderMenu ? (
                  <TableCell className={cn(STICKY_LAST, ROW_HOVER_BG)}>
                    {renderMenu(row)}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
          {/* No totals under no rows: a row of zeros would read as a result. */}
          {report.rows.length === 0 ? null : (
            <tfoot className="sticky bottom-0 z-20 shadow-[0_-1px_0_var(--color-border)]">
              <TableRow className="bg-muted font-medium hover:bg-muted">
                {selectable ? (
                  <TableCell
                    className={cn(STICKY_FIRST_TOTAL, SELECT_COLUMN)}
                  />
                ) : null}
                <TableHead
                  className={cn(
                    "shadow-[1px_0_0_var(--color-border)]",
                    STICKY_FIRST_TOTAL,
                    selectable && STICKY_AFTER_SELECT,
                  )}
                  scope="row"
                >
                  {t("ads.time.table.total")}
                  {totalFirst ? (
                    <span className="flex gap-1 font-normal text-xs sm:hidden">
                      {totalFirst.label}:
                      <span className="font-medium tabular-nums">
                        <Value value={totalFirst.value} />
                      </span>
                    </span>
                  ) : null}
                </TableHead>
                {controls ? <TableCell /> : null}
                {ordered.map((column) => (
                  <TableCell
                    className={cn(
                      "text-right tabular-nums",
                      isNetworkColumn(column) && NETWORK_CELL,
                    )}
                    key={column}
                  >
                    <Value value={totalCell(column, context)} />
                  </TableCell>
                ))}
                {renderMenu ? (
                  <TableCell className={STICKY_LAST_TOTAL} />
                ) : null}
              </TableRow>
            </tfoot>
          )}
        </table>
      </section>
    </>
  )
}

import type {
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import {
  type AttributedAdsBudget,
  type ColumnMissing,
  type ColumnValue,
  rowColumnValue,
  totalColumnValue,
} from "@chatbotx.io/business/ads-export/column-values"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import type { useTranslations } from "next-intl"
import { notCountedReason } from "../components/ads-report-table-parts"
import { formatCtr } from "./ads-attributed-report"
import type { AdsColumnId, NetworkFormat } from "./ads-columns"
import {
  formatCloseRate,
  formatRevenue,
  NETWORK_LABELS,
} from "./ads-time-report"
import { formatCount, formatMoney } from "./format-ads-metric"

type Translate = ReturnType<typeof useTranslations>
type Network = ContactActivityAdProvider

/** A cell: text (with notes under it), one line per currency, or no value with the reason. */
export type CellValue =
  | { kind: "text"; text: string; notes?: string[] }
  | { kind: "lines"; lines: string[] }
  | { kind: "missing"; reason: string }
  | { kind: "dash" }

export type CellContext = {
  report: ReadyAdsAttributedAds
  /** The network picked in the filter; null for all. */
  network: Network | null
  t: Translate
  locale: string
}

const LEVEL_LABEL_KEYS = {
  campaign: "ads.attributed.levels.campaign",
  adSet: "ads.attributed.levels.adSet",
  ad: "ads.attributed.levels.ad",
} as const

function formatNetworkValue(
  value: number,
  format: NetworkFormat,
  currency: string,
  locale: string,
): string {
  switch (format) {
    case "money":
      return formatMoney(locale, value, currency)
    case "percent":
      return formatCtr(locale, value)
    case "decimal":
      return new Intl.NumberFormat(locale, {
        maximumFractionDigits: 2,
      }).format(value)
    default:
      return formatCount(locale, value)
  }
}

/** Why a column has no value, in words. */
function missingReason(
  missing: ColumnMissing,
  { report, t, locale }: CellContext,
): string {
  switch (missing.reason) {
    case "notCounted":
      return notCountedReason(
        missing.coverage === "orders" ? report.orderCoverage : report.coverage,
        t,
        locale,
      )
    case "unsupported": {
      const network = NETWORK_LABELS[missing.network]
      if (missing.levels.length === 0) {
        return t("ads.attributed.missing.unsupported", { network })
      }
      return t("ads.attributed.missing.unsupportedHere", {
        network,
        levels: missing.levels
          .map((level) => t(LEVEL_LABEL_KEYS[level]))
          .join(", "),
      })
    }
    case "notConnected":
    case "notReadYet":
    case "unavailable":
    case "narrowed":
    case "notReturned":
    case "reachRangeTooLong":
    case "reachReadInParts":
      return t(`ads.attributed.missing.${missing.reason}`, {
        network: NETWORK_LABELS[missing.network],
      })
    default:
      return t(`ads.attributed.missing.${missing.reason}`)
  }
}

function budgetNotes(
  budget: AttributedAdsBudget,
  { report, t }: CellContext,
): string[] {
  const notes = [t(`ads.attributed.budget.${budget.period}`)]
  // A child shows the budget it spends from, set on its campaign or ad set.
  if (budget.ownerLevel !== report.level) {
    notes.push(t(`ads.attributed.budget.of.${budget.ownerLevel}`))
  }
  if (budget.sharedCampaignCount !== null) {
    notes.push(
      t("ads.attributed.budget.shared", { count: budget.sharedCampaignCount }),
    )
  }
  return notes
}

/** A column's value for the screen. */
function formatValue(value: ColumnValue, context: CellContext): CellValue {
  const { locale } = context
  switch (value.kind) {
    case "count":
      return { kind: "text", text: formatCount(locale, value.value) }
    case "rate":
      return { kind: "text", text: formatCloseRate(locale, value.value) }
    case "amounts":
      return {
        kind: "lines",
        lines: formatRevenue(locale, value.amounts) ?? [],
      }
    case "network": {
      const text = formatNetworkValue(
        value.value,
        value.format,
        value.currency,
        locale,
      )
      return value.budget
        ? { kind: "text", text, notes: budgetNotes(value.budget, context) }
        : { kind: "text", text }
    }
    case "perCurrency":
      return {
        kind: "lines",
        lines: value.entries.map((entry) =>
          entry.value === null
            ? "-"
            : formatNetworkValue(
                entry.value,
                value.format,
                entry.currency,
                locale,
              ),
        ),
      }
    case "missing":
      return { kind: "missing", reason: missingReason(value.missing, context) }
    default:
      return { kind: "dash" }
  }
}

/** The value of one column in one row. */
export const rowCell = (
  id: AdsColumnId,
  row: AttributedAdsRow,
  context: CellContext,
): CellValue => formatValue(rowColumnValue(id, row, context), context)

/**
 * The totals of one column over every matching row, by the API's rules:
 * ours are sums (phones recounted), the network's one line per currency, and
 * only with one network picked when networks count it differently; reach,
 * frequency and budgets have none.
 */
export const totalCell = (id: AdsColumnId, context: CellContext): CellValue =>
  formatValue(totalColumnValue(id, context), context)

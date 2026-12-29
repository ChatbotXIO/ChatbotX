"use client"

import type {
  BulkPreviewRow,
  BulkUpdateEntitiesOutput,
} from "@chatbotx.io/business/ads-entity-management/entity-bulk-schema"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useLocale, useTranslations } from "next-intl"
import { currencyDecimals, WARNING_KEYS } from "../lib/ads-entity-change"
import { formatMoney } from "../lib/format-ads-metric"
import { useEntityCodeText, useEntityResultText } from "./ads-entity-result"

/** A value of the field a row changes, in words: a name as it is, an amount as money, a time in the person's own format. */
function useValueText() {
  const t = useTranslations()
  const locale = useLocale()
  return (row: BulkPreviewRow, value: string | null): string => {
    if (value === null) {
      return "-"
    }
    switch (row.field) {
      case "budget": {
        const amount = formatMoney(locale, Number(value), row.currency)
        // A daily budget and a lifetime total are not the same money.
        return row.period === null
          ? amount
          : `${amount} ${t(row.period === "lifetime" ? "ads.entityChange.dialog.lifetime" : "ads.entityChange.dialog.daily")}`
      }
      case "spendCap":
      case "bidAmount":
        return formatMoney(locale, Number(value), row.currency)
      case "startTime":
      case "endTime": {
        const time = new Date(value)
        return Number.isNaN(time.getTime())
          ? value
          : new Intl.DateTimeFormat(locale, {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(time)
      }
      default:
        return value
    }
  }
}

const NAME_CELL = "max-w-48 truncate font-medium"

/** One line per object: what it holds now, what it would hold, and why a row is left out or needs a look. */
export function AdsEntityBulkPreviewTable({
  rows,
}: {
  rows: readonly BulkPreviewRow[]
}) {
  const t = useTranslations()
  const valueText = useValueText()
  const codeText = useEntityCodeText()
  const noteOf = (row: BulkPreviewRow): string => {
    if (row.refused) {
      return codeText(row.refused, {
        currency: row.currency,
        decimals: currencyDecimals(row.currency),
        minimumBudget: null,
        seconds: row.retryAfterSeconds ?? null,
      })
    }
    if (row.target !== null && row.target === row.current) {
      return t("ads.entity.bulkEdit.unchanged")
    }
    return row.warnings.map((warning) => t(WARNING_KEYS[warning])).join(" ")
  }
  return (
    <div className="max-h-72 overflow-auto rounded-md border">
      {/* Below sm a row is a card (a four-column table does not fit a phone); from sm up it is a table row. */}
      <ul className="divide-y sm:hidden">
        {rows.map((row) => {
          const note = noteOf(row)
          return (
            <li
              className="flex min-w-0 flex-col gap-1 p-3 text-sm"
              data-refused={row.refused ?? undefined}
              key={row.id}
            >
              <span className="break-words font-medium">
                {row.name ?? row.id}
              </span>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                <dt className="text-muted-foreground">
                  {t("ads.entity.bulkEdit.columnNow")}
                </dt>
                <dd className="min-w-0 break-words">
                  {valueText(row, row.current)}
                </dd>
                <dt className="text-muted-foreground">
                  {t("ads.entity.bulkEdit.columnNew")}
                </dt>
                <dd className="min-w-0 break-words">
                  {row.refused ? "-" : valueText(row, row.target)}
                </dd>
              </dl>
              {note ? (
                <p className="break-words text-muted-foreground text-xs">
                  {note}
                </p>
              ) : null}
            </li>
          )
        })}
      </ul>
      <Table className="hidden sm:table">
        <TableHeader>
          <TableRow>
            <TableHead>{t("ads.entity.bulkEdit.columnName")}</TableHead>
            <TableHead>{t("ads.entity.bulkEdit.columnNow")}</TableHead>
            <TableHead>{t("ads.entity.bulkEdit.columnNew")}</TableHead>
            <TableHead>{t("ads.entity.bulkEdit.columnNote")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow data-refused={row.refused ?? undefined} key={row.id}>
              <TableCell className={NAME_CELL} title={row.name ?? row.id}>
                {row.name ?? row.id}
              </TableCell>
              <TableCell>{valueText(row, row.current)}</TableCell>
              <TableCell>
                {row.refused ? "-" : valueText(row, row.target)}
              </TableCell>
              <TableCell className="whitespace-normal text-xs">
                {noteOf(row)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

/** What each row came to, in words, after the apply. */
export function AdsEntityBulkResultTable({
  results,
  rows,
}: {
  results: BulkUpdateEntitiesOutput["results"]
  rows: readonly BulkPreviewRow[]
}) {
  const t = useTranslations()
  const resultText = useEntityResultText()
  const byId = new Map(rows.map((row) => [row.id, row]))
  return (
    <div className="max-h-72 overflow-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("ads.entity.bulkEdit.columnName")}</TableHead>
            <TableHead>{t("ads.entity.bulkEdit.columnResult")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {results.map((result) => {
            const row = byId.get(result.id)
            return (
              <TableRow data-outcome={result.outcome} key={result.id}>
                <TableCell className={NAME_CELL} title={row?.name ?? result.id}>
                  {row?.name ?? result.id}
                </TableCell>
                <TableCell className="whitespace-normal text-xs">
                  {resultText(result, {
                    currency: row?.currency ?? null,
                    decimals: currencyDecimals(row?.currency ?? null),
                    minimumBudget: null,
                  })}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

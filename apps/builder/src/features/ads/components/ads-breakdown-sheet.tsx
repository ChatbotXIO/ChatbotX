"use client"

import type {
  BreakdownDimension,
  GetBreakdownOutput,
} from "@chatbotx.io/business/ads-breakdown/schema"
import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { FilterSelect } from "@/components/filter-select"
import { orpc } from "@/lib/orpc/query"
import {
  BREAKDOWN_DIMENSION_KEYS,
  BREAKDOWN_FAILURE_KEYS,
  BREAKDOWN_RANGE_DAYS,
  BREAKDOWN_RANGE_KEYS,
  type BreakdownRangeDays,
  breakdownRangeOf,
  breakdownRowLabel,
  isBreakdownRetryable,
} from "../lib/ads-breakdown"
import { formatCount, formatMoney } from "../lib/format-ads-metric"

const DIMENSIONS = Object.keys(BREAKDOWN_DIMENSION_KEYS) as BreakdownDimension[]
const SKELETON_ROWS = ["a", "b", "c", "d"]

/**
 * The audience breakdown of one campaign, ad set or ad: how it did per age,
 * gender, country, placement or device over the last days of its ad account.
 * Read live from the network (cached for a few minutes). Reach is the
 * network's own number of each row; rows overlap, so there is no total.
 */
export function AdsBreakdownSheet({
  onOpenChange,
  row,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const [dimension, setDimension] = useState<BreakdownDimension>("age")
  const [days, setDays] = useState<BreakdownRangeDays>("7")
  // Fixed while the sheet is open: a range that moved with the clock would be a new read on every render.
  const [openedAt] = useState(() => new Date())
  const range = breakdownRangeOf(days, row.account.timezone, openedAt)
  const query = useQuery(
    orpc.adsAPI.getBreakdown.queryOptions({
      input: {
        workspaceId,
        network: row.network,
        adAccountId: row.account.adAccountId,
        level: row.level,
        objectId: row.key,
        dimension,
        ...range,
      },
      retry: 1,
    }),
  )
  const result = query.data
  const coverage = result?.coverage
  const name = row.name ?? row.key

  return (
    <Sheet onOpenChange={onOpenChange} open>
      <SheetContent className="w-full gap-0 sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle>{t("ads.breakdown.title", { name })}</SheetTitle>
          <SheetDescription>{t("ads.breakdown.description")}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              aria-label={t("ads.breakdown.dimension.label")}
              className="flex flex-wrap gap-1"
            >
              {DIMENSIONS.map((value) => (
                <Button
                  aria-pressed={dimension === value}
                  key={value}
                  onClick={() => setDimension(value)}
                  size="sm"
                  type="button"
                  variant={dimension === value ? "default" : "outline"}
                >
                  {t(BREAKDOWN_DIMENSION_KEYS[value])}
                </Button>
              ))}
            </fieldset>
            <FilterSelect
              className="ms-auto min-w-36"
              label={t("ads.breakdown.range.label")}
              onChange={setDays}
              options={BREAKDOWN_RANGE_DAYS.map((value) => ({
                value,
                label: t(BREAKDOWN_RANGE_KEYS[value]),
              }))}
              value={days}
            />
          </div>
          {query.isPending ? (
            <div
              aria-busy="true"
              className="flex flex-col gap-2"
              data-testid="breakdown-skeleton"
            >
              {SKELETON_ROWS.map((id) => (
                <Skeleton className="h-9 w-full" key={id} />
              ))}
            </div>
          ) : null}
          {query.isError ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <span className="text-sm">{t("ads.breakdown.error")}</span>
              <Button
                disabled={query.isFetching}
                onClick={() => query.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.time.error.retry")}
              </Button>
            </div>
          ) : null}
          {coverage?.state === "unavailable" ? (
            <div className="flex flex-wrap items-center gap-2" role="status">
              <p className="text-sm">
                {t(BREAKDOWN_FAILURE_KEYS[coverage.reason])}
              </p>
              {isBreakdownRetryable(coverage.reason) ? (
                <Button
                  disabled={query.isFetching}
                  onClick={() => query.refetch()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {query.isFetching ? (
                    <Loader2Icon aria-hidden="true" className="animate-spin" />
                  ) : null}
                  {t("ads.time.error.retry")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {result && !query.isError && coverage?.state !== "unavailable" ? (
            <BreakdownResult
              dimension={dimension}
              isFetching={query.isFetching}
              result={result}
            />
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** The rows of one answered read: the table, the reach note and the partial notice, or "no delivery" when a complete read has no rows. */
function BreakdownResult({
  dimension,
  isFetching,
  result,
}: {
  dimension: BreakdownDimension
  isFetching: boolean
  result: GetBreakdownOutput
}) {
  const t = useTranslations()
  const locale = useLocale()
  if (result.rows.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("ads.breakdown.empty")}
      </p>
    )
  }
  return (
    <>
      <section
        aria-label={t("ads.breakdown.caption", {
          dimension: t(BREAKDOWN_DIMENSION_KEYS[dimension]),
        })}
        className={cn(
          "overflow-x-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isFetching && "opacity-60",
        )}
        data-testid="breakdown-table"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
        tabIndex={0}
      >
        <table className="w-full caption-bottom text-sm">
          <caption className="sr-only">
            {t("ads.breakdown.caption", {
              dimension: t(BREAKDOWN_DIMENSION_KEYS[dimension]),
            })}
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">
                {t(BREAKDOWN_DIMENSION_KEYS[dimension])}
              </TableHead>
              {(
                [
                  "spend",
                  "impressions",
                  "reach",
                  "clicks",
                  "conversations",
                  "leads",
                  "purchases",
                ] as const
              ).map((column) => (
                <TableHead
                  className="whitespace-nowrap text-right"
                  key={column}
                  scope="col"
                >
                  {t(`ads.breakdown.column.${column}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.rows.map((item) => (
              <TableRow key={item.key}>
                <TableCell className="whitespace-nowrap font-medium">
                  {breakdownRowLabel({
                    dimension,
                    key: item.key,
                    locale,
                    genderLabel: (gender) =>
                      t(`ads.breakdown.gender.${gender}`),
                    unknownLabel: t("ads.breakdown.unknown"),
                    valueLabel: (messageKey) => t(messageKey),
                  })}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(
                    locale,
                    item.spend === null ? null : Number(item.spend),
                    result.currency,
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.impressions)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.reach)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.clicks)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.conversationsStarted)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.leads)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(locale, item.purchases)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </table>
      </section>
      <p className="text-muted-foreground text-xs">
        {t("ads.breakdown.reachNote")}
      </p>
      {result.coverage.state === "partial" ? (
        <p className="text-amber-700 text-xs dark:text-amber-400" role="status">
          {t("ads.breakdown.partial")}
        </p>
      ) : null}
    </>
  )
}

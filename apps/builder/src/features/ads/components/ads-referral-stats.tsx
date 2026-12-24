"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { formatCurrencyValue } from "@/features/integration-google-ads/lib/stats-format"
import { orpc } from "@/lib/orpc/query"
import { isReportTimeout, retryReportQuery } from "../lib/report-outcome"
import type { ReferralStatsResponse } from "../schema/referral-stats"

const AD_ROWS_LIMIT = 50
const SKELETON_ROW_KEYS = ["a", "b", "c"] as const

type AdReferralStat = ReferralStatsResponse["data"][number]

function formatRevenue(
  locale: string,
  revenue: AdReferralStat["revenue"],
): string {
  if (revenue.length === 0) {
    return "-"
  }
  return revenue
    .map(({ currency, amount }) => formatAmount(locale, currency, amount))
    .join(" + ")
}

/** No currency (a rule that recorded none) shows as a bare number. */
function formatAmount(
  locale: string,
  currency: string | null,
  amount: string,
): string {
  return currency
    ? formatCurrencyValue(locale, amount, currency)
    : new Intl.NumberFormat(locale).format(amount as Intl.StringNumericLiteral)
}

/**
 * Conversions are credited only once a conversion rule fires for a contact that
 * came from an ad; until then their three columns would be a wall of zeros.
 */
function AdStatsTable({
  rows,
  locale,
}: {
  rows: AdReferralStat[]
  locale: string
}) {
  const t = useTranslations("adsReferralStats")
  const hasConversions = rows.some(
    (ad) => ad.leads > 0 || ad.purchases > 0 || ad.revenue.length > 0,
  )

  return (
    // The card has no side padding so the row lines reach its edges: the outer
    // cells take the header's padding instead.
    <Table className="[&_:is(th,td):first-child]:ps-6 [&_:is(th,td):last-child]:pe-6">
      <TableHeader>
        <TableRow>
          <TableHead>{t("ad")}</TableHead>
          <TableHead className="text-end">{t("contacts")}</TableHead>
          <TableHead className="text-end">{t("firstTouch")}</TableHead>
          {hasConversions ? (
            <>
              <TableHead className="text-end">{t("leads")}</TableHead>
              <TableHead className="text-end">{t("purchases")}</TableHead>
              <TableHead className="text-end">{t("revenue")}</TableHead>
            </>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((ad) => (
          <TableRow key={ad.adId}>
            <TableCell>
              <div className="font-medium">{ad.title ?? ad.adId}</div>
              {ad.title ? (
                <div className="font-mono text-muted-foreground text-xs">
                  {ad.adId}
                </div>
              ) : null}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {ad.anyTouchContacts.toLocaleString(locale)}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {ad.firstTouchContacts.toLocaleString(locale)}
            </TableCell>
            {hasConversions ? (
              <>
                <TableCell className="text-end tabular-nums">
                  {ad.leads.toLocaleString(locale)}
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {ad.purchases.toLocaleString(locale)}
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {formatRevenue(locale, ad.revenue)}
                </TableCell>
              </>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function StatsBody({
  stats,
  locale,
}: {
  stats: UseQueryResult<ReferralStatsResponse>
  locale: string
}) {
  const t = useTranslations("adsReferralStats")
  const tCommon = useTranslations()

  if (stats.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2 px-6">
        {SKELETON_ROW_KEYS.map((key) => (
          <Skeleton className="h-9 w-full" key={key} />
        ))}
      </div>
    )
  }

  if (stats.isError) {
    return isReportTimeout(stats.error) ? (
      <p className="px-6 text-destructive text-sm" role="alert">
        {t("timeout")}
      </p>
    ) : (
      <div className="flex items-center gap-3 px-6">
        <p className="text-destructive text-sm" role="alert">
          {tCommon("messages.errorLoadingData")}
        </p>
        <Button
          disabled={stats.isFetching}
          onClick={() => stats.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {stats.isFetching ? <Loader2Icon className="animate-spin" /> : null}
          {tCommon("actions.retry")}
        </Button>
      </div>
    )
  }

  if (stats.data.data.length === 0) {
    return <p className="px-6 text-muted-foreground text-sm">{t("empty")}</p>
  }

  return <AdStatsTable locale={locale} rows={stats.data.data} />
}

/**
 * Contacts per ad over the dashboard's date range: how many each ad reached,
 * how many met the business through it first, and (once any are credited) its
 * conversions. Loads on its own so a slow report never delays the dashboard.
 */
export function AdsReferralStats({
  workspaceId,
  channel,
  range,
}: {
  workspaceId: string
  channel?: AdsEligibleChannelType
  range: { from: string; to: string; tz?: string }
}) {
  const t = useTranslations("adsReferralStats")
  const locale = useLocale()
  const stats = useQuery({
    ...orpc.adsAPI.getReferralStats.queryOptions({
      input: {
        workspaceId,
        from: range.from,
        to: range.to,
        tz: range.tz || undefined,
        channel,
        limit: AD_ROWS_LIMIT,
      },
    }),
    retry: retryReportQuery,
  })

  return (
    <Card className="min-w-0 max-w-full">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <StatsBody locale={locale} stats={stats} />
      </CardContent>
    </Card>
  )
}

"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import { useAdsTimeScope } from "../hooks/use-ads-time-scope"
import { isEmptyReport, timeExportColumns } from "../lib/ads-time-report"
import { AdsPageHeader } from "./ads-page-header"
import { AdsPrintFilterSummary } from "./ads-print-filter-summary"
import {
  ADS_PRINT_HIDE_CLASS,
  ADS_PRINT_PAGE_CLASS,
  AdsReportOutputActions,
} from "./ads-report-output-actions"
import { ReportMessage, ReportSkeleton } from "./ads-report-table-parts"
import { AdsTimeChart } from "./ads-time-chart"
import { AdsTimeFilters } from "./ads-time-filters"
import { AdsTimeTable } from "./ads-time-table"

/**
 * The Ads Time tab: phones, conversations and new orders from ads over time,
 * as a chart and a table of buckets, from the private twin of
 * `ads.getTimeReport`; Download saves the same table as CSV and Print prints it.
 */
export function AdsTimeView({
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  /** Every inbox of the workspace, on any channel. */
  inboxOptions: readonly AdsFactReportInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const scope = useAdsTimeScope(inboxOptions, workspaceTimezone)
  const query = useQuery(
    orpc.adsAPI.getTimeReport.queryOptions({
      // No placeholder: numbers of other filters must never show under these.
      input: { workspaceId, ...scope.input },
      // One retry, so a failing report shows its error card in seconds, not after the default 3 backoffs.
      retry: 1,
    }),
  )
  const report = query.data

  const content = () => {
    if (query.isError) {
      return (
        <ReportMessage
          action={
            <Button
              onClick={() => query.refetch()}
              type="button"
              variant="outline"
            >
              {t("ads.time.error.retry")}
            </Button>
          }
          body={t("ads.time.error.body")}
          title={t("ads.time.error.title")}
        />
      )
    }
    if (!report) {
      return <ReportSkeleton testId="ads-time-skeleton" withChart />
    }
    if (isEmptyReport(report)) {
      const filtered = scope.filterCount > 0 || scope.params.network !== null
      return (
        <ReportMessage
          body={t(
            filtered ? "ads.time.empty.body" : "ads.time.empty.bodyNoFilters",
          )}
          title={t("ads.time.empty.title")}
        />
      )
    }
    return (
      <>
        {report.countedSince === null ? (
          <p
            className="rounded-md border bg-muted/50 px-3 py-2 text-muted-foreground text-sm"
            role="status"
          >
            {t("ads.time.notStarted")}
          </p>
        ) : null}
        <AdsTimeChart bucket={scope.bucket} report={report} />
        <AdsTimeTable bucket={scope.bucket} report={report} />
      </>
    )
  }

  return (
    <div className={ADS_PRINT_PAGE_CLASS}>
      <AdsPageHeader
        actions={
          <AdsReportOutputActions
            input={
              report
                ? {
                    workspaceId,
                    tab: "time",
                    ...scope.input,
                    columns: timeExportColumns(report),
                  }
                : null
            }
          />
        }
        title={t("ads.nav.time")}
      />
      <div className={ADS_PRINT_HIDE_CLASS}>
        <AdsTimeFilters
          inboxOptions={inboxOptions}
          scope={scope}
          workspaceCreatedAt={workspaceCreatedAt}
          workspaceTimezone={workspaceTimezone}
        />
      </div>
      <AdsPrintFilterSummary
        channel={scope.params.channel}
        inboxIds={scope.inboxIds}
        inboxOptions={inboxOptions}
        network={scope.params.network}
        range={scope.range}
      />
      {scope.rangeClamped ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.overview.rangeClamped")}
        </p>
      ) : null}
      <Card>
        <CardContent
          aria-busy={query.isFetching}
          className="flex flex-col gap-4 px-4"
        >
          {content()}
        </CardContent>
      </Card>
    </div>
  )
}

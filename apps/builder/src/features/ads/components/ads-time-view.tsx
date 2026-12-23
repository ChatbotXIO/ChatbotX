"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import {
  type AdsTimeInboxOption,
  useAdsTimeScope,
} from "../hooks/use-ads-time-scope"
import { isEmptyReport } from "../lib/ads-time-report"
import { AdsPageHeader } from "./ads-page-header"
import { AdsTimeChart } from "./ads-time-chart"
import { AdsTimeFilters } from "./ads-time-filters"
import { AdsTimeTable } from "./ads-time-table"

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"] as const

function Message({
  action,
  body,
  title,
}: {
  action?: React.ReactNode
  body: string
  title: string
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <p className="font-medium">{title}</p>
      <p className="max-w-md text-muted-foreground text-sm">{body}</p>
      {action}
    </div>
  )
}

function TimeSkeleton() {
  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-3"
      data-testid="ads-time-skeleton"
    >
      <Skeleton className="h-60 w-full" />
      {SKELETON_ROWS.map((key) => (
        <Skeleton className="h-10 w-full" key={key} />
      ))}
    </div>
  )
}

/**
 * The Ads Time tab: phones, conversations and new orders from ads over time,
 * as a chart and a table of buckets, from the private twin of
 * `ads.getTimeReport`.
 */
export function AdsTimeView({
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  /** Every inbox of the workspace, on any channel. */
  inboxOptions: readonly AdsTimeInboxOption[]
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
        <Message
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
      return <TimeSkeleton />
    }
    if (isEmptyReport(report)) {
      return (
        <Message
          body={t("ads.time.empty.body")}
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
    <>
      <AdsPageHeader title={t("ads.nav.time")} />
      <AdsTimeFilters
        inboxOptions={inboxOptions}
        scope={scope}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceTimezone={workspaceTimezone}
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
    </>
  )
}

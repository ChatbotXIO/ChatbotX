"use client"

import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import { MAX_SEARCH_LENGTH } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type {
  CampaignSortKey,
  ReadyCampaignPerformanceReport,
} from "@chatbotx.io/business/ads-analytics/campaign-performance-report-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { SearchIcon, TriangleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import { type ReactNode, useState } from "react"
import { googleAdsSettingsPath } from "@/features/integration-google-ads/lib/constants"
import { orpc } from "@/lib/orpc/query"
import { parseLocalDateKey, toLocalDateKey } from "../lib/ads-date-key"
import {
  AD_METRICS,
  type AdMetricKey,
  formatAdMetric,
} from "../lib/format-ads-metric"
import { minutesOf, retryReportQuery } from "../lib/report-outcome"
import {
  adsCampaignParsers,
  resolveAdsRange,
} from "../schema/ads-overview-search-params"
import { AdsPageHeader } from "./ads-page-header"
import {
  ARIA_SORT,
  SortableHead,
  type SortDirection,
  STATUS_DISPLAY,
} from "./ads-performance-table"
import { TABLE_SKELETON_ROWS } from "./ads-performance-view"
import { AdsReportPager } from "./ads-report-pager"

const SEARCH_DEBOUNCE_MS = 300
/** The six network columns, in table order; the label, format and sort key come from the shared ad metrics. */
const CAMPAIGN_METRICS = [
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
] as const satisfies readonly AdMetricKey[] & readonly CampaignSortKey[]

/** The copy of every state that replaces the table; `unavailable` also covers a spent read budget with no earlier copy. */
const BLOCK_COPY = {
  notConnected: {
    title: "ads.google.states.notConnected.title",
    body: "ads.google.states.notConnected.body",
    fixable: true,
  },
  reconnectRequired: {
    title: "ads.google.states.reconnectRequired.title",
    body: "ads.google.states.reconnectRequired.body",
    fixable: true,
  },
  adAccountNotFound: {
    title: "ads.google.states.adAccountNotFound.title",
    body: "ads.google.states.adAccountNotFound.body",
    fixable: true,
  },
  tooLarge: {
    title: "ads.overview.states.tooLarge.title",
    body: "ads.overview.states.tooLarge.body",
    fixable: false,
  },
  unavailable: {
    title: "ads.google.states.unavailable.title",
    body: "ads.google.states.unavailable.body",
    fixable: false,
  },
  failed: {
    title: "ads.overview.states.failed.title",
    body: "ads.overview.states.failed.body",
    fixable: false,
  },
} as const satisfies Record<
  string,
  { title: string; body: string; fixable: boolean }
>

function BlockPanel({
  block,
  canManage,
  onRetry,
  retryAfterSeconds,
  workspaceId,
}: {
  block: keyof typeof BLOCK_COPY
  canManage: boolean
  onRetry?: () => void
  retryAfterSeconds?: number
  workspaceId: string
}) {
  const t = useTranslations()
  const copy = BLOCK_COPY[block]
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
        <p className="font-medium">{t(copy.title)}</p>
        <p className="max-w-md text-muted-foreground text-sm">
          {t(copy.body, { minutes: minutesOf(retryAfterSeconds) })}
        </p>
        {copy.fixable && canManage ? (
          <Link
            className={buttonVariants({ variant: "outline" })}
            href={googleAdsSettingsPath(workspaceId)}
          >
            {t("ads.nav.connections")}
          </Link>
        ) : null}
        {onRetry ? (
          <Button onClick={onRetry} type="button" variant="outline">
            {t("actions.retry")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}

function CampaignTable({
  onSort,
  report,
  sort,
}: {
  onSort: (key: CampaignSortKey) => void
  report: ReadyCampaignPerformanceReport
  sort: { key: CampaignSortKey; direction: SortDirection }
}) {
  const t = useTranslations()
  const locale = useLocale()
  const context = { locale, currency: report.adAccount.currency || null }
  const metricsOf = (values: ReadyCampaignPerformanceReport["totals"]) =>
    CAMPAIGN_METRICS.map((key) => (
      <TableCell className="text-right tabular-nums" key={key}>
        {formatAdMetric(key, values[key], context)}
      </TableCell>
    ))
  return (
    <Table>
      <caption className="sr-only">{t("ads.google.campaigns.title")}</caption>
      <TableHeader>
        <TableRow>
          <TableHead
            aria-sort={sort.key === "name" ? ARIA_SORT[sort.direction] : "none"}
            className="sticky left-0 z-10 min-w-48 bg-background"
            scope="col"
          >
            <button
              className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onSort("name")}
              type="button"
            >
              {t("ads.performance.table.name")}
            </button>
          </TableHead>
          <TableHead scope="col">{t("ads.performance.table.status")}</TableHead>
          {CAMPAIGN_METRICS.map((key) => (
            <SortableHead
              className="text-right"
              key={key}
              label={t(AD_METRICS[key].labelKey)}
              onSort={onSort}
              sort={sort}
              sortKey={key}
            />
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {report.rows.map((row) => (
          <TableRow key={row.campaignId}>
            <TableCell className="sticky left-0 min-w-48 bg-background font-medium">
              {row.campaignName}
            </TableCell>
            <TableCell>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${STATUS_DISPLAY[row.status].dot}`}
                />
                {t(STATUS_DISPLAY[row.status].labelKey)}
              </span>
            </TableCell>
            {metricsOf(row)}
          </TableRow>
        ))}
      </TableBody>
      <TableFooter>
        <TableRow>
          <TableCell colSpan={2}>{t("ads.google.campaigns.total")}</TableCell>
          {metricsOf(report.totals)}
        </TableRow>
      </TableFooter>
    </Table>
  )
}

/** The Ads page for the Google network: the connected account's campaigns (cost, impressions, clicks and their ratios). */
export function AdsGoogleCampaignView({
  canManage,
  networkSelect,
  workspaceCreatedAt,
  workspaceId,
}: {
  canManage: boolean
  /** The Meta / Google switch, shown in the header. */
  networkSelect: ReactNode
  workspaceCreatedAt: Date
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const [params, setParams] = useQueryStates(adsCampaignParsers, {
    clearOnDefault: true,
  })
  const range = resolveAdsRange(params)
  const [search, setSearch] = useState(params.q ?? "")
  const input = {
    workspaceId,
    network: "google",
    from: range.from,
    to: range.to,
    search: params.q ?? undefined,
    sortBy: params.sort,
    sortDirection: params.dir,
    page: params.page,
    perPage: params.perPage,
    snapshotId: params.snapshotId ?? undefined,
  } as const
  const report = useQuery(
    orpc.adsAPI.getCampaignPerformanceReport.queryOptions({
      input,
      retry: retryReportQuery,
      // The table stays while only its own params change; another range is another report.
      placeholderData: (previous) =>
        previous?.state === "ready" && previous.snapshotId === params.snapshotId
          ? previous
          : undefined,
    }),
  )
  const ready = report.data?.state === "ready" ? report.data : null
  /** Table params keep the snapshot (paging, sorting and searching cost no Google call) and restart at page 1 unless the page is what changed. */
  const setTable = (patch: Partial<typeof params>) =>
    setParams({ page: 1, ...patch, snapshotId: ready?.snapshotId ?? null })
  const commitSearch = useDebouncedCallback(
    (value: string) => setTable({ q: value.trim() || null }),
    SEARCH_DEBOUNCE_MS,
  )
  const rangeDates = {
    from: parseLocalDateKey(range.from),
    to: parseLocalDateKey(range.to),
  }

  const body = (() => {
    if (report.isError) {
      return (
        <BlockPanel
          block="failed"
          canManage={canManage}
          onRetry={() => report.refetch()}
          workspaceId={workspaceId}
        />
      )
    }
    if (!report.data) {
      return (
        <div aria-busy="true" className="flex flex-col gap-2">
          {TABLE_SKELETON_ROWS.map((key) => (
            <Skeleton className="h-10 w-full" key={key} />
          ))}
        </div>
      )
    }
    if (report.data.state !== "ready") {
      const data = report.data
      return (
        <BlockPanel
          block={data.state}
          canManage={canManage}
          onRetry={
            data.state === "unavailable" ? () => report.refetch() : undefined
          }
          retryAfterSeconds={
            data.state === "unavailable" ? data.retryAfterSeconds : undefined
          }
          workspaceId={workspaceId}
        />
      )
    }
    const data = report.data
    return (
      <>
        {data.isStale ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              {t("ads.google.stale", {
                time: new Intl.DateTimeFormat(locale, {
                  timeStyle: "short",
                }).format(data.dataAsOf),
              })}
            </AlertDescription>
          </Alert>
        ) : null}
        <Card>
          <CardContent
            aria-busy={report.isPlaceholderData}
            className="flex flex-col gap-3 px-0"
          >
            <h2 className="px-4 font-medium text-base">
              {t("ads.google.campaigns.title")}
            </h2>
            {data.totalCount === 0 ? (
              <p className="px-4 py-6 text-center text-muted-foreground text-sm">
                {t("ads.google.campaigns.empty")}
              </p>
            ) : (
              <CampaignTable
                onSort={(key) =>
                  setTable({
                    sort: key,
                    dir:
                      params.sort === key && params.dir === "desc"
                        ? "asc"
                        : "desc",
                  })
                }
                report={data}
                sort={{ key: params.sort, direction: params.dir }}
              />
            )}
            {data.totalCount > 0 ? (
              <AdsReportPager
                onChange={setTable}
                perPage={params.perPage}
                report={data}
              />
            ) : null}
          </CardContent>
        </Card>
      </>
    )
  })()

  return (
    <>
      <AdsPageHeader
        actions={networkSelect}
        title={t("ads.nav.adPerformance")}
      />
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        {ready ? (
          <p className="text-muted-foreground text-sm">
            {t("ads.overview.lastUpdated", {
              time: new Intl.DateTimeFormat(locale, {
                timeStyle: "short",
              }).format(ready.dataAsOf),
            })}
          </p>
        ) : null}
        <div className="ms-auto flex flex-wrap items-end justify-end gap-2">
          <DateRangePresetFilter
            defaultPreset={resolvePresetOption(rangeDates, workspaceCreatedAt)}
            initialFrom={rangeDates.from.getTime()}
            initialTo={rangeDates.to.getTime()}
            key={`${range.from}_${range.to}`}
            onChange={(next) =>
              setParams({
                from: toLocalDateKey(next.from),
                to: toLocalDateKey(next.to),
                page: 1,
                snapshotId: null,
              })
            }
            onRefresh={() =>
              queryClient.invalidateQueries({
                queryKey: orpc.adsAPI.getCampaignPerformanceReport.key(),
              })
            }
            workspaceCreatedAt={workspaceCreatedAt}
          />
        </div>
      </div>
      <search className="relative min-w-64 max-w-xl">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label={t("ads.google.campaigns.search")}
          className="h-10 pl-9 text-base md:text-base"
          maxLength={MAX_SEARCH_LENGTH}
          onChange={(event) => {
            setSearch(event.target.value)
            commitSearch(event.target.value)
          }}
          placeholder={t("ads.google.campaigns.search")}
          type="search"
          value={search}
        />
      </search>
      {body}
    </>
  )
}

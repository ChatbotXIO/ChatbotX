"use client"

import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import type { ReadyAdsCreatives } from "@chatbotx.io/business/ads-creatives/schema"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { useEffect } from "react"
import { NoticeAlert } from "@/components/notice-alert"
import { orpc } from "@/lib/orpc/query"
import { useAdsCreativesScope } from "../hooks/use-ads-creatives-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import {
  buildCreativeAdsHref,
  CREATIVE_SORT_LABEL_KEYS,
  creativesOutcomeOf,
  revenueCurrenciesOf,
  splitByRank,
} from "../lib/ads-creatives"
import { formatMoney } from "../lib/format-ads-metric"
import {
  type AdsReportBlock,
  blockOfAccounts,
  minutesOf,
} from "../lib/report-outcome"
import { formatUpdatedAt } from "../lib/updated-at"
import { lastDaysRange } from "../schema/ads-overview-search-params"
import {
  AdsCountedFromNotice,
  AdsInsightsDelayedNotice,
  AdsWholeDaysNotice,
} from "./ads-attributed-notices"
import { AdsCreativeCard } from "./ads-creative-card"
import { AdsCreativesFilters } from "./ads-creatives-filters"
import { AdsPageHeader } from "./ads-page-header"
import { AdsReportStatePanel } from "./ads-report-state-panel"
import { ReportMessage } from "./ads-report-table-parts"

const LAST_7_DAYS = 7
const SKELETON_CARDS = ["a", "b", "c", "d", "e", "f", "g", "h"] as const

/** One column on a phone, more as the page widens: as many as fit 14rem cards, never more than four (so metric labels are never cut). */
const GRID_CLASS =
  "grid grid-cols-[repeat(auto-fill,minmax(max(14rem,calc((100%-3rem)/4)),1fr))] gap-4"

const DETAILS_WARNING_KEYS = {
  accountThrottled: "ads.creatives.detailsWarning.accountThrottled",
  appThrottled: "ads.creatives.detailsWarning.appThrottled",
  rateLimited: "ads.creatives.detailsWarning.rateLimited",
  providerUnavailable: "ads.creatives.detailsWarning.providerUnavailable",
  reconnectRequired: "ads.creatives.detailsWarning.reconnectRequired",
  adAccountNotFound: "ads.creatives.detailsWarning.adAccountNotFound",
  busy: "ads.creatives.detailsWarning.busy",
} as const satisfies Record<
  NonNullable<ReadyAdsCreatives["detailsWarning"]>["reason"],
  string
>

/** The URL names no account: the account list alone can already say there is nothing to read. */
function accountsBlockOf(
  urlAccount: string | null,
  accounts: Pick<
    UseQueryResult<ReportingAdAccounts>,
    "data" | "isLoadingError"
  >,
): AdsReportBlock | null {
  if (urlAccount !== null) {
    return null
  }
  if (accounts.isLoadingError) {
    return "failed"
  }
  return accounts.data ? blockOfAccounts(accounts.data) : null
}

function CreativesSkeleton() {
  return (
    <div
      aria-busy="true"
      className={GRID_CLASS}
      data-testid="ads-creatives-skeleton"
    >
      {SKELETON_CARDS.map((key) => (
        <Skeleton className="h-80 w-full rounded-xl" key={key} />
      ))}
    </div>
  )
}

/**
 * Ads > Creatives: the creatives the ads of ONE Meta ad account use now, with
 * their image and text and the summed results of their ads over the chosen
 * dates, best first by the chosen result (`adsAPI.listCreatives`, the private
 * twin of `ads.listCreatives`). Read only; Meta is the only source.
 */
export function AdsCreativesView({
  canManage,
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  canManage: boolean
  /** Every inbox of the workspace, on any channel: the filters. */
  inboxOptions: readonly AdsFactReportInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const accounts = useQuery(
    orpc.adsAPI.listReportingAdAccounts.queryOptions({
      input: { workspaceId },
    }),
  )
  const scope = useAdsCreativesScope(
    inboxOptions,
    workspaceTimezone,
    accounts.data?.data[0]?.id ?? null,
  )
  const { params } = scope
  const query = useQuery(
    orpc.adsAPI.listCreatives.queryOptions({
      // No placeholder: numbers of other filters must never show under these.
      input: { workspaceId, ...scope.input },
      enabled: scope.canQuery,
      retry: 1,
    }),
  )
  const report = query.data
  const ready = report?.state === "ready" ? report : null
  const currencies = ready ? revenueCurrenciesOf(ready.totals) : null
  // The one currency a revenue sort compares in: the URL's when the totals have it, else their first.
  const revenueCurrency =
    currencies?.find((currency) => currency === params.sortCurrency) ??
    currencies?.[0] ??
    null

  // A revenue sort whose currency the totals lack: their first one, else the default sort.
  const needsSortFit =
    currencies !== null &&
    params.sort === "revenue" &&
    (revenueCurrency === null || revenueCurrency !== params.sortCurrency)
  const { fitSortCurrency } = scope
  useEffect(() => {
    if (needsSortFit) {
      fitSortCurrency(revenueCurrency)
    }
  }, [needsSortFit, revenueCurrency, fitSortCurrency])

  // A page past the last one (the results shrank): back to the last page, replacing the history entry.
  const lastPage = Math.max(1, ready?.pageCount ?? 1)
  const isPastLastPage = ready !== null && params.page > lastPage
  const { setPage } = scope
  useEffect(() => {
    if (isPastLastPage) {
      setPage(lastPage)
    }
  }, [isPastLastPage, lastPage, setPage])

  const accountsBlock = accountsBlockOf(params.account, accounts)

  const renderContent = () => {
    if (accountsBlock === "adAccountNotFound") {
      return (
        <ReportMessage
          action={
            <Link
              className={buttonVariants({ variant: "outline" })}
              href={`/space/${workspaceId}/ads/connections`}
            >
              {t("ads.creatives.states.noAccounts.action")}
            </Link>
          }
          body={t("ads.creatives.states.noAccounts.body")}
          title={t("ads.creatives.states.noAccounts.title")}
        />
      )
    }
    if (accountsBlock !== null) {
      return (
        <AdsReportStatePanel
          allAccounts={false}
          canManage={canManage}
          clearFilters={scope.clearFilters}
          outcome={{ kind: "blocked", block: accountsBlock, retry: accounts }}
          returnTo="adsCreatives"
          showLast7Days={() => scope.setRange(lastDaysRange(LAST_7_DAYS))}
          workspaceId={workspaceId}
        />
      )
    }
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
      return <CreativesSkeleton />
    }
    if (report.state !== "ready") {
      return (
        <AdsReportStatePanel
          allAccounts={false}
          canManage={canManage}
          clearFilters={scope.clearFilters}
          outcome={creativesOutcomeOf(report, query)}
          returnTo="adsCreatives"
          showLast7Days={() => scope.setRange(lastDaysRange(LAST_7_DAYS))}
          workspaceId={workspaceId}
        />
      )
    }
    return (
      <ReadyCreatives
        report={report}
        revenueCurrency={revenueCurrency}
        scope={scope}
        workspaceId={workspaceId}
      />
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <AdsPageHeader title={t("ads.nav.creatives")} />
      <AdsCreativesFilters
        accounts={accounts}
        currencies={currencies}
        hasCreatives={(ready?.totalCount ?? 0) > 0}
        inboxOptions={inboxOptions}
        revenueCurrency={revenueCurrency}
        scope={scope}
        statusCounts={ready?.statusCounts ?? null}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceTimezone={workspaceTimezone}
      />
      <p className="text-muted-foreground text-sm">{t("ads.creatives.hint")}</p>
      {scope.rangeClamped ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.overview.rangeClamped")}
        </p>
      ) : null}
      {ready ? <ReadyNotices report={ready} /> : null}
      <div aria-busy={query.isFetching}>{renderContent()}</div>
    </div>
  )
}

/** What a ready answer says about its numbers: whole days, counted-from, a stale or late read, and the contents it could not read. */
function ReadyNotices({ report }: { report: ReadyAdsCreatives }) {
  const t = useTranslations()
  const locale = useLocale()
  const timing = {
    coverage: report.coverage,
    orderCoverage: report.orderCoverage,
    effectiveRange: report.effectiveRange,
    expandedToWholeDays: report.expandedToWholeDays,
    timezone: report.attributionTimezone,
  }
  const warning = report.detailsWarning
  return (
    <>
      <AdsWholeDaysNotice report={timing} />
      <AdsCountedFromNotice report={timing} />
      {report.isStale ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.creatives.notices.stale", {
            time: formatUpdatedAt(locale, Date.parse(report.dataAsOf)),
          })}
        </p>
      ) : null}
      <AdsInsightsDelayedNotice insights={report.source.insights} />
      {report.adsWithoutCreative.count > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("ads.creatives.withoutCreativeNote", {
            count: report.adsWithoutCreative.count,
            spend: formatMoney(
              locale,
              report.adsWithoutCreative.spend,
              report.adAccount.currency,
            ),
          })}
        </p>
      ) : null}
      {warning ? (
        <NoticeAlert
          role="status"
          title={t("ads.creatives.detailsWarning.title")}
          tone="warning"
        >
          <p>
            {t(DETAILS_WARNING_KEYS[warning.reason], {
              minutes: minutesOf(warning.retryAfterSeconds),
            })}
          </p>
        </NoticeAlert>
      ) : null}
    </>
  )
}

/** The cards of a ready answer, or why there are none; the group of creatives a ratio sort cannot rank; the pager. */
function ReadyCreatives({
  report,
  revenueCurrency,
  scope,
  workspaceId,
}: {
  report: ReadyAdsCreatives
  revenueCurrency: string | null
  scope: ReturnType<typeof useAdsCreativesScope>
  workspaceId: string
}) {
  const t = useTranslations()
  const { params } = scope
  if (report.totalCount === 0) {
    return scope.hasFilters ? (
      <ReportMessage
        action={
          <Button onClick={scope.clearFilters} type="button" variant="outline">
            {t("ads.performance.clearFilters")}
          </Button>
        }
        body={t("ads.overview.states.noMatch.body")}
        title={t("ads.creatives.states.noMatch")}
      />
    ) : (
      <ReportMessage
        body={t("ads.creatives.states.empty.body")}
        title={t("ads.creatives.states.empty.title")}
      />
    )
  }
  const { ranked, notRanked } = splitByRank(report.creatives)
  const renderCards = (creatives: typeof report.creatives) => (
    <div className={GRID_CLASS}>
      {creatives.map((creative) => (
        <AdsCreativeCard
          accountCurrency={report.adAccount.currency}
          adsHref={buildCreativeAdsHref({
            workspaceId,
            adAccountId: report.adAccount.id,
            creativeId: creative.creativeId,
            range: scope.range,
            channel: params.channel,
            inboxIds: scope.inboxIds,
          })}
          creative={creative}
          key={creative.creativeId}
          revenueCurrency={revenueCurrency}
          sortKey={params.sort}
        />
      ))}
    </div>
  )
  return (
    <div className="flex flex-col gap-6">
      {ranked.length > 0 ? renderCards(ranked) : null}
      {notRanked.length > 0 ? (
        <section
          aria-labelledby="creatives-not-ranked"
          className="flex flex-col gap-3"
        >
          <div>
            <h2 className="font-semibold text-base" id="creatives-not-ranked">
              {t("ads.creatives.groups.notEnoughData.title")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {report.rankRule.minImpressions === null
                ? t("ads.creatives.groups.notEnoughData.bodyNoValue", {
                    sort: t(CREATIVE_SORT_LABEL_KEYS[report.rankRule.sortBy]),
                  })
                : t("ads.creatives.groups.notEnoughData.body", {
                    count: report.rankRule.minImpressions,
                    sort: t(CREATIVE_SORT_LABEL_KEYS[report.rankRule.sortBy]),
                  })}
            </p>
          </div>
          {renderCards(notRanked)}
        </section>
      ) : null}
      <CreativesPager onPage={scope.setPage} report={report} />
      <p className="text-muted-foreground text-xs">
        {t("ads.creatives.summedNote")}
      </p>
    </div>
  )
}

/** The range label and previous / next buttons (the page size is the server's). */
function CreativesPager({
  onPage,
  report,
}: {
  onPage: (page: number) => void
  report: ReadyAdsCreatives
}) {
  const t = useTranslations()
  const pageCount = Math.max(1, report.pageCount)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground">
        {t("ads.creatives.pager.range", {
          from: (report.page - 1) * report.perPage + 1,
          to: Math.min(report.page * report.perPage, report.totalCount),
          total: report.totalCount,
        })}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={report.page <= 1}
          onClick={() => onPage(report.page - 1)}
          type="button"
          variant="outline"
        >
          {t("ads.performance.pager.previous")}
        </Button>
        <span aria-live="polite">
          {t("ads.performance.pager.page", {
            page: report.page,
            pages: pageCount,
          })}
        </span>
        <Button
          disabled={report.page >= pageCount}
          onClick={() => onPage(report.page + 1)}
          type="button"
          variant="outline"
        >
          {t("ads.performance.pager.next")}
        </Button>
      </div>
    </div>
  )
}

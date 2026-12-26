"use client"

import type { ReadyAdPerformanceReport } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { useQuery } from "@tanstack/react-query"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { useAdsReportPage } from "../hooks/use-ads-report-page"
import {
  type AdsInboxOption,
  useAdsReportScope,
} from "../hooks/use-ads-report-scope"
import { zonedRangeInstants } from "../lib/ads-date-key"
import {
  AD_METRICS,
  type AdMetricKey,
  formatAdMetric,
  formatCount,
} from "../lib/format-ads-metric"
import {
  blockOfFailedReport,
  hasNoAds,
  retryReportQuery,
} from "../lib/report-outcome"
import { AdsAttentionCard } from "./ads-attention-card"
import {
  ConversationsFallbackOverview,
  ConversationsOnlyChart,
} from "./ads-conversations-fallback"
import { AdsDailyChart } from "./ads-daily-chart"
import { CardGroup, MetricCard } from "./ads-metric-cards"
import { AdsOverviewCards } from "./ads-overview-cards"
import { AdsPageHeader } from "./ads-page-header"
import { AdsReferralStats } from "./ads-referral-stats"
import {
  AdsReportAccountsNotice,
  hasSameAccountCoverage,
} from "./ads-report-accounts-notice"
import { AdsReportFilters } from "./ads-report-filters"
import { AdsReportPageTop } from "./ads-report-page-top"
import { AdsReportStateNotice, DeliveryError } from "./ads-report-state-panel"
import { AdsStaleNotice } from "./ads-report-warnings"

/** Card order of each group (the table's column order differs). */
const FACEBOOK_CARDS = [
  "spend",
  "impressions",
  "reach",
  "linkClicks",
  "linkCtr",
  "linkCpc",
  "cpm",
  "messagingConversationsStarted",
] as const satisfies readonly AdMetricKey[]
const CONVERSATION_CARDS = [
  "conversations",
  "costPerConversation",
] as const satisfies readonly AdMetricKey[]
const SKELETON_CARD_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"] as const

/**
 * The totals the cards show. Conversations include the ones our data cannot tie
 * to an ad (the daily chart counts them too), so the cost per conversation is
 * the spend over both.
 */
function overviewTotals(
  report: ReadyAdPerformanceReport,
): ReadyAdPerformanceReport["totals"] {
  const conversations =
    report.totals.conversations + report.unattributed.conversations
  return {
    ...report.totals,
    conversations,
    costPerConversation:
      conversations > 0 ? report.totals.spend / conversations : null,
  }
}

/** Why a report has no reach: it cannot be summed over accounts or inboxes. Nothing when Meta simply sent none. */
function reachHintKey(report: ReadyAdPerformanceReport | null): string | null {
  if (report?.inboxes) {
    return "ads.overview.reach.inbox"
  }
  return report && !report.adAccount ? "ads.overview.reach.accounts" : null
}

function OverviewSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {SKELETON_CARD_KEYS.map((key) => (
          <Skeleton className="h-[4.5rem]" key={key} />
        ))}
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  )
}

function DeliveryCard({
  channel,
  integrationIds,
  range,
  timezone,
  workspaceId,
}: {
  channel?: AdsEligibleChannelType
  /** The integrations of the filtered inboxes; undefined = the whole channel. */
  integrationIds?: string[]
  range: { from: string; to: string }
  timezone: string
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const delivery = useQuery(
    orpc.adsAPI.getCapiDeliverySummary.queryOptions({
      input: {
        workspaceId,
        ...zonedRangeInstants(range, timezone),
        timezone,
        channel,
        integrationIds,
        allChannels: channel ? undefined : true,
      },
      retry: retryReportQuery,
    }),
  )
  const counts = [
    ["ads.analytics.delivery.sent", delivery.data?.sent],
    ["ads.analytics.delivery.pending", delivery.data?.pending],
    ["ads.analytics.delivery.failed", delivery.data?.failed],
  ] as const

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2 className="font-medium text-base">
          {t("ads.analytics.delivery.title")}
        </h2>
        {delivery.isLoadingError ? (
          <DeliveryError error={delivery.error} />
        ) : (
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2.5">
            {counts.map(([labelKey, count]) => (
              <Card className="min-w-0 gap-1 px-4 py-3" key={labelKey}>
                <dt
                  className="truncate text-muted-foreground text-sm"
                  title={t(labelKey)}
                >
                  {t(labelKey)}
                </dt>
                <dd className="font-semibold text-xl tabular-nums">
                  {count === undefined ? (
                    <Skeleton className="h-7 w-12" />
                  ) : (
                    formatCount(locale, count)
                  )}
                </dd>
              </Card>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  )
}

export function AdsOverviewView({
  canManage,
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  canManage: boolean
  /** Ads-eligible inboxes of the workspace, for the Inbox filter. */
  inboxOptions: readonly AdsInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  /** The timezone the reads take days in when no report or ad account names one. */
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const page = useAdsReportPage({
    canManage,
    inboxOptions,
    workspaceId,
    workspaceTimezone,
    emptyBlockOf: (candidate, { inboxIds }) => {
      // Conversations without an ad still count here: that is not an empty account.
      if (!hasNoAds(candidate) || candidate.unattributed.conversations > 0) {
        return null
      }
      if (inboxIds.length === 0) {
        return "noAds"
      }
      // With an inbox filter an empty report means no ad has conversations
      // there, not that the account has no ads: the filter is the thing to clear,
      // unless the conversations come from ads outside the report's accounts.
      return candidate.otherAds.conversations > 0 ? null : "noInboxMatch"
    },
  })
  const {
    baseInput,
    canRetarget,
    outcome,
    ready,
    scope,
    setRetarget,
    showConversationsFallback,
    timezone,
  } = page
  const {
    adAccountId,
    channel,
    currency,
    inboxIds,
    inboxSelectionEmpty,
    integrationIds,
    range,
    reportEnabled,
  } = scope
  const daily = useQuery(
    orpc.adsAPI.getDailyPerformanceReport.queryOptions({
      input: baseInput,
      enabled: reportEnabled,
      retry: retryReportQuery,
    }),
  )
  // The spend chart cannot be drawn: our own counts still can.
  const dailyFailed =
    daily.isLoadingError ||
    (daily.data !== undefined && daily.data.state !== "ready")
  const reachHint = reachHintKey(ready)
  const metricContext = { locale, currency: ready?.currency ?? null }
  const totals =
    outcome.kind === "ready" ? overviewTotals(outcome.report) : null
  const perAdQuery = new URLSearchParams({
    ...range,
    ...(adAccountId ? { adAccountId } : {}),
    ...(currency ? { currency } : {}),
    ...(channel ? { channel } : {}),
  })
  if (inboxIds.length > 0) {
    perAdQuery.set("inboxIds", inboxIds.join(","))
  }
  const ownNumbers = inboxSelectionEmpty ? null : (
    <AdsOverviewCards
      adAccountId={adAccountId}
      channel={channel}
      inboxIds={inboxIds}
      range={range}
      workspaceId={workspaceId}
      workspaceTimezone={workspaceTimezone}
    />
  )
  const conversationStats = (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {inboxSelectionEmpty ? null : (
        <DeliveryCard
          channel={channel}
          integrationIds={integrationIds}
          range={range}
          timezone={timezone}
          workspaceId={workspaceId}
        />
      )}
      {inboxIds.length > 0 ? null : (
        <AdsReferralStats
          channel={channel}
          range={{ ...range, tz: timezone }}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )

  return (
    <>
      <AdsPageHeader
        actions={
          canRetarget ? (
            <Button
              onClick={() => setRetarget({ adId: null, adName: null })}
              type="button"
              variant="outline"
            >
              {t("ads.analytics.retarget")}
            </Button>
          ) : null
        }
        title={t("ads.nav.overview")}
      />
      <AdsAttentionCard canManage={canManage} workspaceId={workspaceId} />
      <AdsReportPageTop
        page={page}
        returnTo="adsOverview"
        workspaceCreatedAt={workspaceCreatedAt}
      >
        {showConversationsFallback ? (
          <ConversationsFallbackOverview
            channel={channel}
            inboxIds={inboxIds}
            range={range}
            timezone={timezone}
            workspaceId={workspaceId}
          />
        ) : null}
      </AdsReportPageTop>
      {ownNumbers}
      {outcome.kind === "loading" ? <OverviewSkeleton /> : null}
      {ready && totals ? (
        <>
          <CardGroup
            swatch="bg-blue-700 dark:bg-blue-300"
            title={t("ads.overview.groups.facebook")}
          >
            {FACEBOOK_CARDS.map((key) => (
              <MetricCard
                hint={
                  key === "reach" && totals.reach === null && reachHint
                    ? t(reachHint)
                    : undefined
                }
                key={key}
                label={t(AD_METRICS[key].labelKey)}
                source={AD_METRICS[key].source}
                value={formatAdMetric(key, totals[key], metricContext)}
              />
            ))}
          </CardGroup>
          <CardGroup
            swatch="bg-border"
            title={t("ads.overview.groups.conversations")}
          >
            {CONVERSATION_CARDS.map((key) => (
              <MetricCard
                key={key}
                label={t(AD_METRICS[key].labelKey)}
                source={AD_METRICS[key].source}
                value={formatAdMetric(key, totals[key], metricContext)}
              />
            ))}
            {ready.otherAds.conversations > 0 ? (
              <MetricCard
                hint={t("ads.performance.otherAds.hint")}
                label={t("ads.overview.otherAds")}
                source="conversations"
                value={formatCount(locale, ready.otherAds.conversations)}
              />
            ) : null}
          </CardGroup>
          <Card>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium text-base">
                  {t("ads.overview.chart.title")}
                </h2>
                <Link
                  className="text-primary text-sm hover:underline"
                  href={`/space/${workspaceId}/ads/ad-performance?${perAdQuery.toString()}`}
                >
                  {t("ads.overview.chart.perAdLink")}
                </Link>
              </div>
              {ready.inboxes ? (
                <p className="text-muted-foreground text-sm">
                  {t("ads.overview.chart.inboxSpendCaption")}
                </p>
              ) : null}
              {daily.isPending ? <Skeleton className="h-60 w-full" /> : null}
              {daily.isLoadingError ? (
                <p className="text-destructive text-sm" role="alert">
                  {t("messages.errorLoadingData")}
                </p>
              ) : null}
              {daily.data?.state === "ready" ? (
                <>
                  <AdsStaleNotice
                    dataAsOf={daily.data.dataAsOf}
                    isStale={daily.data.isStale}
                    warnings={daily.data.warnings}
                  />
                  {hasSameAccountCoverage(daily.data, ready) ? null : (
                    <AdsReportAccountsNotice report={daily.data} />
                  )}
                  <AdsDailyChart
                    currency={daily.data.currency}
                    points={daily.data.points}
                  />
                </>
              ) : null}
              {daily.data && daily.data.state !== "ready" ? (
                <AdsReportStateNotice
                  {...blockOfFailedReport(daily.data)}
                  allAccounts={!adAccountId}
                  retry={daily}
                />
              ) : null}
              {dailyFailed ? (
                <ConversationsOnlyChart
                  channel={channel}
                  inboxIds={inboxIds}
                  range={range}
                  timezone={timezone}
                  workspaceId={workspaceId}
                />
              ) : null}
            </CardContent>
          </Card>
        </>
      ) : null}
      {outcome.kind === "loading" ? null : conversationStats}
    </>
  )
}

/**
 * Overview for a tenant that hides Meta Ads: our own numbers of every network,
 * conversation delivery and clicks, with the date, channel and inbox filters.
 * No Meta account list, no Meta report request and no Meta account filter, so
 * the cards count Google, TikTok and tracking-link ads too.
 */
export function AdsOwnNumbersOverview({
  canManage,
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  canManage: boolean
  inboxOptions: readonly AdsInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const scope = useAdsReportScope(workspaceId, inboxOptions, {
    withMetaAccounts: false,
  })
  const { channel, inboxIds, inboxSelectionEmpty, integrationIds, range } =
    scope
  return (
    <>
      <AdsPageHeader title={t("ads.nav.overview")} />
      <AdsAttentionCard canManage={canManage} workspaceId={workspaceId} />
      <AdsReportFilters
        dataAsOf={null}
        reportCurrency={null}
        scope={scope}
        workspaceCreatedAt={workspaceCreatedAt}
      />
      {inboxSelectionEmpty ? null : (
        <AdsOverviewCards
          channel={channel}
          inboxIds={inboxIds}
          range={range}
          workspaceId={workspaceId}
          workspaceTimezone={workspaceTimezone}
        />
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {inboxSelectionEmpty ? null : (
          <DeliveryCard
            channel={channel}
            integrationIds={integrationIds}
            range={range}
            timezone={workspaceTimezone}
            workspaceId={workspaceId}
          />
        )}
        {inboxIds.length > 0 ? null : (
          <AdsReferralStats
            channel={channel}
            range={{ ...range, tz: workspaceTimezone }}
            workspaceId={workspaceId}
          />
        )}
      </div>
    </>
  )
}

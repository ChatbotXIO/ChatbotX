"use client"

import type { AdConversationsReport } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { useQuery } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { AD_METRICS, formatCount } from "../lib/format-ads-metric"
import { retryReportQuery } from "../lib/report-outcome"
import { AdConversationsTable } from "./ads-conversations-table"
import { AdsDailyChart } from "./ads-daily-chart"
import { CardGroup, MetricCard } from "./ads-metric-cards"
import { DeliveryError } from "./ads-report-state-panel"
import type { ChannelRowAction } from "./ads-row-menu"

type ConversationsScope = {
  channel?: AdsEligibleChannelType
  /** The inboxes of the Inbox filter; undefined = the whole channel. */
  inboxIds?: string[]
  range: { from: string; to: string }
  timezone: string
  workspaceId: string
}

/** Our own conversation, lead and purchase counts: no Meta call, so it works without Facebook. */
function useAdConversations({
  channel,
  inboxIds,
  range,
  timezone,
  workspaceId,
}: ConversationsScope) {
  return useQuery(
    orpc.adsAPI.getAdConversationsReport.queryOptions({
      input: {
        workspaceId,
        ...range,
        timezone,
        conversationChannel: channel,
        inboxIds: inboxIds?.length ? inboxIds : undefined,
      },
      retry: retryReportQuery,
    }),
  )
}

const hasActivity = ({ totals }: AdConversationsReport): boolean =>
  totals.conversations + totals.leads + totals.purchases > 0

function FallbackCaption() {
  const t = useTranslations()
  return (
    <p className="text-muted-foreground text-sm">
      {t("ads.overview.conversationsOnly")}
    </p>
  )
}

/** The conversations chart of our own data (no spend), with its caption: shown where the spend chart cannot be. */
export function ConversationsOnlyChart(scope: ConversationsScope) {
  const report = useAdConversations(scope)
  if (report.isLoadingError) {
    return <DeliveryError error={report.error} />
  }
  if (!report.data) {
    return <Skeleton aria-busy="true" className="h-60 w-full" />
  }
  if (!hasActivity(report.data)) {
    return null
  }
  return (
    <>
      <FallbackCaption />
      <AdsDailyChart points={report.data.points} />
    </>
  )
}

/** Overview, when Facebook data cannot be read: the conversations total and the daily chart. */
export function ConversationsFallbackOverview(scope: ConversationsScope) {
  const t = useTranslations()
  const locale = useLocale()
  const report = useAdConversations(scope)
  if (report.isLoadingError) {
    return <DeliveryError error={report.error} />
  }
  if (!report.data) {
    return <Skeleton aria-busy="true" className="h-72 w-full" />
  }
  if (!hasActivity(report.data)) {
    return null
  }

  return (
    <>
      <FallbackCaption />
      <CardGroup
        swatch="bg-border"
        title={t("ads.overview.groups.conversations")}
      >
        <MetricCard
          label={t(AD_METRICS.conversations.labelKey)}
          source="conversations"
          value={formatCount(locale, report.data.totals.conversations)}
        />
      </CardGroup>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2 className="font-medium text-base">
            {t("ads.overview.chart.title")}
          </h2>
          <AdsDailyChart points={report.data.points} />
        </CardContent>
      </Card>
    </>
  )
}

/** Ad Performance, when Facebook data cannot be read: the ads that have conversations, with their row menu. */
export function ConversationsFallbackTable({
  broadcastAction,
  inboxes,
  onRetarget,
  ...scope
}: ConversationsScope & {
  broadcastAction?: ChannelRowAction
  inboxes: readonly AdsInboxOption[]
  onRetarget?: (adId: string) => void
}) {
  const t = useTranslations()
  const report = useAdConversations(scope)
  if (report.isLoadingError) {
    return <DeliveryError error={report.error} />
  }
  if (!report.data) {
    return <Skeleton aria-busy="true" className="h-40 w-full" />
  }
  if (report.data.ads.length === 0) {
    return null
  }

  return (
    <>
      <FallbackCaption />
      <AdConversationsTable
        broadcastAction={broadcastAction}
        inboxes={inboxes}
        onRetarget={onRetarget}
        range={scope.range}
        rows={report.data.ads}
        title={t("ads.performance.table.title")}
        workspaceId={scope.workspaceId}
      />
    </>
  )
}

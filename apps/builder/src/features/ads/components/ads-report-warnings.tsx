"use client"

import type {
  AdInsightProvenance,
  InsightProvenance,
  ReadyAdPerformanceReport,
  ReportWarning,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { TriangleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { buildMessagingAdsToolPath } from "@/features/ads-campaign/lib/tool-path"
import type { FacebookAdsReturnTarget } from "@/features/ads-connect/lib/return-target"
import { useConnectMeta } from "@/features/integration-facebook-ads/hooks/use-connect-meta"
import { minutesOf } from "../lib/report-outcome"
import { formatUpdatedAt, updatedAtOf } from "../lib/updated-at"

/** The notice of each reason a stale snapshot can be served; `someSourcesNeedReconnect` has its own alert. */
const STALE_NOTICE_KEYS = {
  accountThrottled: "ads.overview.warnings.throttled",
  appThrottled: "ads.overview.warnings.throttled",
  providerUnavailable: "ads.overview.warnings.providerUnavailable",
  rateLimited: "ads.overview.warnings.rateLimited",
} as const satisfies Partial<Record<ReportWarning["code"], string>>

function staleNoticeOf(warnings: readonly ReportWarning[]) {
  for (const warning of warnings) {
    if (warning.code !== "someSourcesNeedReconnect") {
      return {
        key: STALE_NOTICE_KEYS[warning.code],
        retryAfterSeconds: warning.retryAfterSeconds,
      }
    }
  }
  return null
}

/** The notice for stale numbers (Facebook throttling or unavailable, a spent report budget), with when they are from; nothing when the warnings carry no such reason. */
export function AdsStaleNotice({
  dataAsOf,
  isStale,
  warnings,
}: {
  dataAsOf: number
  /** Only a snapshot being served in place of a fresh read is stale; a fresh report with an excluded account is not. */
  isStale: boolean
  warnings: readonly ReportWarning[]
}) {
  const t = useTranslations()
  const locale = useLocale()
  const staleNotice = isStale ? staleNoticeOf(warnings) : null
  if (!staleNotice) {
    return null
  }
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertDescription>
        {t(staleNotice.key, {
          time: new Intl.DateTimeFormat(locale, {
            timeStyle: "short",
          }).format(dataAsOf),
          minutes: minutesOf(staleNotice.retryAfterSeconds),
        })}
      </AlertDescription>
    </Alert>
  )
}

/**
 * What the stored copy says about itself: late when the sync is behind (with
 * when the numbers are from), and reach that could not be read now. Never
 * replaces the numbers.
 */
export function AdsInsightsNotice({
  report,
}: {
  report: {
    dataAsOf: number
    insights: InsightProvenance | AdInsightProvenance
  }
}) {
  const t = useTranslations()
  const locale = useLocale()
  const { insights } = report
  const updatedAt = updatedAtOf(report)
  const isReachUnavailable =
    "reach" in insights && insights.reach?.source === "unavailable"
  if (!(insights.isDelayed || isReachUnavailable)) {
    return null
  }
  return (
    <>
      {insights.isDelayed ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {updatedAt === null
              ? t("ads.overview.warnings.insightsDelayedUnknown")
              : t("ads.overview.warnings.insightsDelayed", {
                  time: formatUpdatedAt(locale, updatedAt),
                })}
          </AlertDescription>
        </Alert>
      ) : null}
      {isReachUnavailable ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {t("ads.overview.warnings.reachUnavailable")}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}

/** Degraded-but-usable data: stale numbers (Facebook throttling or unavailable, a spent report budget) and connections that need reconnecting. Never replaces the numbers. */
export function AdsReportWarnings({
  canManage,
  report,
  returnTo,
  workspaceId,
}: {
  canManage: boolean
  report: ReadyAdPerformanceReport
  /** The page a reconnect returns to. */
  returnTo: FacebookAdsReturnTarget
  workspaceId: string
}) {
  const t = useTranslations()
  const { connect, isPending } = useConnectMeta(workspaceId, returnTo)
  const needsReconnect = report.sources.filter(
    (source) => source.health === "reconnectRequired",
  )
  const channelSource = needsReconnect.find(
    (source) => source.kind === "channel",
  )
  const reconnectsHere =
    canManage && needsReconnect.some((source) => source.kind === "workspace")
  const reconnectHref =
    !reconnectsHere && channelSource?.channel
      ? buildMessagingAdsToolPath({
          workspaceId,
          channel: channelSource.channel,
        })
      : null

  return (
    <>
      <AdsStaleNotice
        dataAsOf={report.dataAsOf}
        isStale={report.isStale}
        warnings={report.warnings}
      />
      <AdsInsightsNotice report={report} />
      {needsReconnect.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {t("ads.overview.warnings.someSourcesNeedReconnect", {
              source: needsReconnect
                .map((source) => source.label ?? t("facebookAds.title"))
                .join(", "),
            })}
            {reconnectsHere ? (
              <Button
                disabled={isPending}
                onClick={connect}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.overview.actions.reconnect")}
              </Button>
            ) : null}
            {reconnectHref && canManage ? (
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                href={reconnectHref}
              >
                {t("ads.overview.actions.reconnect")}
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}

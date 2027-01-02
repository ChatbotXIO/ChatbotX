"use client"

import type { InsightProvenance } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReadyAdsAttributedAds } from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { useLocale, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { NoticeAlert } from "@/components/notice-alert"
import { missingNetworks, wholeDayLabels } from "../lib/ads-attributed-report"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import { formatUpdatedAt } from "../lib/updated-at"

// v2: the tip gained the link-click change, so it shows again once.
const INFO_TIP_STORAGE_KEY = "chatbotx:ads-attributed-info-tip-dismissed-v2"
const SECONDS_PER_MINUTE = 60

/** The counted families' lines: conversations with phones, orders, or both when they start together. */
const COUNTED_FROM_KEYS = {
  conversations: "ads.attributed.countedFrom.conversations",
  orders: "ads.attributed.countedFrom.orders",
  all: "ads.attributed.countedFrom.all",
} as const
type CountedFamily = keyof typeof COUNTED_FROM_KEYS
const NOT_COUNTED_KEYS = {
  conversations: "ads.attributed.notCountedRange.conversations",
  orders: "ads.attributed.notCountedRange.orders",
  all: "ads.attributed.notCountedRange.all",
} as const

const readDismissed = (): boolean => {
  try {
    return window.localStorage.getItem(INFO_TIP_STORAGE_KEY) === "1"
  } catch {
    // Private windows and blocked site data: the tip shows again, nothing breaks.
    return false
  }
}

/**
 * The one-time tip on how the Ads page counts, until the member closes it in
 * this browser. Read after mount, so the server and first client render agree
 * (hidden until then: it never flashes for someone who closed it).
 */
export function AdsAttributedInfoTip({
  isMeta,
}: {
  /** The link-click note concerns Meta columns only. */
  isMeta: boolean
}) {
  const t = useTranslations()
  const [isShown, setIsShown] = useState(false)
  useEffect(() => {
    setIsShown(!readDismissed())
  }, [])
  if (!isShown) {
    return null
  }
  const dismiss = () => {
    setIsShown(false)
    try {
      window.localStorage.setItem(INFO_TIP_STORAGE_KEY, "1")
    } catch {
      // Not remembered across reloads; closed for now.
    }
  }
  return (
    <NoticeAlert
      dismissLabel={t("ads.attributed.infoTip.dismiss")}
      onDismiss={dismiss}
      role="status"
      title={t("ads.attributed.infoTip.title")}
      tone="default"
    >
      <p>{t("ads.attributed.infoTip.body")}</p>
      {isMeta ? <p>{t("ads.attributed.infoTip.linkClicks")}</p> : null}
    </NoticeAlert>
  )
}

/** "Counted in whole days": the range had hours, the report widened them. */
export function AdsWholeDaysNotice({
  report,
}: {
  report: Pick<
    ReadyAdsAttributedAds,
    "effectiveRange" | "expandedToWholeDays" | "timezone"
  >
}) {
  const t = useTranslations()
  const locale = useLocale()
  if (!report.expandedToWholeDays) {
    return null
  }
  return (
    <p className="text-muted-foreground text-sm" role="status">
      {t("ads.attributed.wholeDays", wholeDayLabels(report, locale))}
    </p>
  )
}

/**
 * From when our numbers count, per family (conversations and phones, orders),
 * when the range is only partly counted; one line when both start together.
 * A family with nothing counted in the range says so. A fully counted family
 * has no line.
 */
export function AdsCountedFromNotice({
  report,
}: {
  report: Pick<ReadyAdsAttributedAds, "coverage" | "orderCoverage" | "timezone">
}) {
  const t = useTranslations()
  const locale = useLocale()
  const formatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: report.timezone,
  })
  const partial = (
    [
      { family: "conversations", coverage: report.coverage },
      { family: "orders", coverage: report.orderCoverage },
    ] as const
  ).filter((entry) => !entry.coverage.complete)
  const [first, second] = partial
  const lines: { family: CountedFamily; countedFrom: string | null }[] =
    first &&
    second &&
    first.coverage.countedFrom === second.coverage.countedFrom
      ? [{ family: "all", countedFrom: first.coverage.countedFrom }]
      : partial.map((entry) => ({
          family: entry.family,
          countedFrom: entry.coverage.countedFrom,
        }))
  if (lines.length === 0) {
    return null
  }
  return (
    <div
      className="flex flex-col gap-0.5 text-muted-foreground text-sm"
      data-testid="ads-counted-from"
      role="status"
    >
      {lines.map(({ family, countedFrom }) => (
        <p key={family}>
          {countedFrom
            ? t(COUNTED_FROM_KEYS[family], {
                datetime: formatter.format(new Date(countedFrom)),
              })
            : t(NOT_COUNTED_KEYS[family])}
        </p>
      ))}
    </div>
  )
}

/**
 * Below campaign level: Google's Performance Max campaigns have no ad group
 * and no ad, so this tab adds up to less than the Campaigns tab.
 */
export function AdsPerformanceMaxNotice({
  report,
}: {
  report: ReadyAdsAttributedAds
}) {
  const t = useTranslations()
  const count =
    report.networkCoverage.find((entry) => entry.network === "google")
      ?.performanceMaxCampaignIds?.length ?? 0
  if (report.level === "campaign" || count === 0) {
    return null
  }
  return (
    <p className="text-muted-foreground text-sm" role="status">
      {t("ads.attributed.performanceMaxNote", { count })}
    </p>
  )
}

/**
 * TikTok read: its GMV Max campaigns are never in its ad reports, and its
 * purchase columns are website purchases only (docs only, not checked on a
 * real account).
 */
export function AdsTiktokNotice({ report }: { report: ReadyAdsAttributedAds }) {
  const t = useTranslations()
  const tiktok = report.networkCoverage.find(
    (entry) => entry.network === "tiktok",
  )
  if (!tiktok?.gmvMaxNotIncluded) {
    return null
  }
  return (
    <p className="text-muted-foreground text-sm" role="status">
      {t("ads.attributed.tiktokNote")}
    </p>
  )
}

/**
 * Every network whose numbers are not in, with why: our own numbers stay
 * complete. A stale read says when it was taken.
 */
export function AdsNetworkCoverageNotice({
  report,
}: {
  report: ReadyAdsAttributedAds
}) {
  const t = useTranslations()
  const locale = useLocale()
  const missing = missingNetworks(report.networkCoverage)
  if (missing.length === 0) {
    return null
  }
  const timeFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  })
  const reasonOf = (entry: (typeof missing)[number]): string => {
    if (entry.state === "notConnected") {
      return t("ads.attributed.coverage.notConnected")
    }
    if (entry.state === "connected") {
      return t("ads.attributed.coverage.stale", {
        time: entry.dataAsOf ? timeFormat.format(new Date(entry.dataAsOf)) : "",
      })
    }
    const cause = t(
      `ads.attributed.coverage.reasons.${entry.reason ?? "providerUnavailable"}`,
    )
    const reason =
      entry.state === "partial"
        ? t("ads.attributed.coverage.partial", {
            count: entry.excludedAccountCount ?? 0,
            reason: cause,
          })
        : cause
    return entry.retryAfterSeconds
      ? `${reason} ${t("ads.attributed.coverage.retryAfter", {
          minutes: Math.max(
            1,
            Math.ceil(entry.retryAfterSeconds / SECONDS_PER_MINUTE),
          ),
        })}`
      : reason
  }
  return (
    <div
      className="rounded-md border bg-muted/50 px-3 py-2 text-sm"
      data-testid="ads-network-coverage"
      role="status"
    >
      <p className="text-muted-foreground">
        {missing.some((entry) => entry.accountSelectionNarrows)
          ? t("ads.attributed.coverage.titleSelection")
          : t("ads.attributed.coverage.title")}
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {missing.map((entry) => (
          <li key={entry.network}>
            {t("ads.attributed.coverage.item", {
              network: NETWORK_LABELS[entry.network],
              reason: reasonOf(entry),
            })}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Meta's numbers of an ad-level report come from our stored copy: when they are late, say from when they are. */
export function AdsMetaInsightsNotice({
  report,
}: {
  report: ReadyAdsAttributedAds
}) {
  const meta = report.networkCoverage.find((entry) => entry.network === "meta")
  return meta?.insights ? (
    <AdsInsightsDelayedNotice insights={meta.insights} />
  ) : null
}

/** The late-numbers line of any report built from our stored daily copy: from when they are, or that the time is unknown. */
export function AdsInsightsDelayedNotice({
  insights,
}: {
  insights: Pick<InsightProvenance, "isDelayed"> & {
    delivery: Pick<InsightProvenance["delivery"], "dataAsOf">
  }
}) {
  const t = useTranslations()
  const locale = useLocale()
  if (!insights.isDelayed) {
    return null
  }
  const updatedAt = insights.delivery.dataAsOf
  return (
    <p className="text-muted-foreground text-sm" role="status">
      {updatedAt === null
        ? t("ads.overview.warnings.insightsDelayedUnknown")
        : t("ads.overview.warnings.insightsDelayed", {
            time: formatUpdatedAt(locale, updatedAt),
          })}
    </p>
  )
}

"use client"

import type {
  AdsCreative,
  CreativeFatigue,
  CreativeSortKey,
} from "@chatbotx.io/business/ads-creatives/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Card } from "@chatbotx.io/ui/components/ui/card"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ImageOffIcon, TrendingDownIcon } from "lucide-react"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import {
  CREATIVE_MISSING_REASON_KEYS,
  CREATIVE_SORT_LABEL_KEYS,
  type CreativeMetric,
  creativeMetricOf,
  isSmallImage,
  isTinyImage,
} from "../lib/ads-creatives"
import {
  formatCount,
  formatMetaPercent,
  formatMoney,
} from "../lib/format-ads-metric"
import { MissingValue } from "./ads-report-table-parts"

/** The side of the thumbnail Meta was asked for (`thumbnail_width(320)`): the `<img>`'s explicit size. */
const THUMBNAIL_SIDE = 320

const FORMAT_LABEL_KEYS = {
  dynamic: "ads.creatives.format.dynamic",
  carousel: "ads.creatives.format.carousel",
  video: "ads.creatives.format.video",
  image: "ads.creatives.format.image",
  text: "ads.creatives.format.text",
  unknown: "ads.creatives.format.unknown",
} as const satisfies Record<AdsCreative["format"], string>

const STATE_LABEL_KEYS = {
  on: "ads.creatives.state.on",
  off: "ads.creatives.state.off",
  unknown: "ads.creatives.state.unknown",
} as const satisfies Record<AdsCreative["state"], string>

const FATIGUE_REASON_KEYS = {
  notCovered: "ads.creatives.fatigue.reasons.notCovered",
  notEnoughImpressions: "ads.creatives.fatigue.reasons.notEnoughImpressions",
  noBaselineClicks: "ads.creatives.fatigue.reasons.noBaselineClicks",
  stale: "ads.creatives.fatigue.reasons.stale",
  missingMetrics: "ads.creatives.fatigue.reasons.missingMetrics",
} as const satisfies Record<NonNullable<CreativeFatigue["reason"]>, string>

/** The metrics every card shows, in order; the sorted one is marked (and added first when it is none of them). */
const BASE_METRIC_KEYS = [
  "spend",
  "conversations",
  "costPerConversation",
  "ctr",
] as const satisfies readonly CreativeSortKey[]

const STATE_TONE = {
  on: "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  off: "border-transparent bg-muted text-muted-foreground",
  unknown: "border-transparent bg-muted text-muted-foreground",
} as const satisfies Record<AdsCreative["state"], string>

/**
 * The creative's image: an `<img>` on purpose (Meta's URLs are transient and
 * of many hosts, so the image optimizer would cache a dead link). https only,
 * lazy, no referrer. A small source keeps its own size on a neutral background
 * instead of being stretched blurry; a tiny one (share posts give 21x21), a
 * missing one and a failing one are the placeholder, with no retry.
 */
function CreativeThumbnail({
  name,
  url,
}: {
  name: string | null
  url: string | null
}) {
  const t = useTranslations()
  // The server only returns https URLs (`thumbnailUrl` of the API).
  const safeUrl = url
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [smallSize, setSmallSize] = useState<{
    url: string
    width: number
    height: number
  } | null>(null)
  if (safeUrl === null || failedUrl === safeUrl) {
    return (
      <div
        className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground"
        data-testid="creative-placeholder"
      >
        <ImageOffIcon aria-hidden="true" className="size-8" />
        <span className="text-xs">{t("ads.creatives.card.noImage")}</span>
      </div>
    )
  }
  const small = smallSize?.url === safeUrl ? smallSize : null
  return (
    // biome-ignore lint/performance/noImgElement: Meta's image URLs are transient and of many hosts
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: load and error are the image's lifecycle, not interactions
    <img
      alt={name ?? t("ads.creatives.card.imageAlt")}
      className={cn(
        small
          ? "max-h-full max-w-full object-contain"
          : "size-full object-cover",
        "bg-muted",
      )}
      height={THUMBNAIL_SIDE}
      loading="lazy"
      onError={() => setFailedUrl(safeUrl)}
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget
        // Too small to be a picture (a 21x21 share thumbnail): the placeholder, as for a failed image.
        if (isTinyImage({ naturalWidth, naturalHeight })) {
          setFailedUrl(safeUrl)
        } else if (isSmallImage({ naturalWidth, naturalHeight })) {
          setSmallSize({
            url: safeUrl,
            width: naturalWidth,
            height: naturalHeight,
          })
        }
      }}
      referrerPolicy="no-referrer"
      src={safeUrl}
      style={small ? { width: small.width, height: small.height } : undefined}
      width={THUMBNAIL_SIDE}
    />
  )
}

function useMetricText() {
  const locale = useLocale()
  return (metric: CreativeMetric): string => {
    if (metric.value === null) {
      return "-"
    }
    if (metric.format === "money") {
      return formatMoney(locale, metric.value, metric.currency || null)
    }
    if (metric.format === "percent") {
      return formatMetaPercent(metric.value)
    }
    return formatCount(locale, metric.value)
  }
}

function MetricCell({
  isSorted,
  label,
  metric,
}: {
  isSorted: boolean
  label: string
  metric: CreativeMetric
}) {
  const t = useTranslations()
  const text = useMetricText()(metric)
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="wrap-break-word text-muted-foreground text-xs leading-tight">
        {label}
      </dt>
      <dd
        className={cn(
          "whitespace-nowrap text-sm tabular-nums",
          isSorted && "font-semibold",
        )}
        data-sorted={isSorted || undefined}
      >
        {metric.reason ? (
          <MissingValue
            reason={t(CREATIVE_MISSING_REASON_KEYS[metric.reason])}
          />
        ) : (
          text
        )}
      </dd>
    </div>
  )
}

const formatDay = (locale: string, day: string): string =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`))

/**
 * The CTR trend. A falling one is a chip with the numbers behind it (hover or
 * keyboard); an unknown one is only a muted line with its reason; a steady one
 * shows nothing.
 */
function FatigueIndicator({ fatigue }: { fatigue: CreativeFatigue }) {
  const t = useTranslations()
  const locale = useLocale()
  if (fatigue.state === "steady") {
    return null
  }
  if (fatigue.state === "unknown") {
    const reason = fatigue.reason
      ? t(FATIGUE_REASON_KEYS[fatigue.reason])
      : t("ads.creatives.fatigue.reasons.unknown")
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-label={`${t("ads.creatives.fatigue.unknown")}: ${reason}`}
              className="cursor-help rounded-sm text-muted-foreground text-xs focus-visible:outline-2 focus-visible:outline-ring"
              data-fatigue="unknown"
              type="button"
            />
          }
        >
          {t("ads.creatives.fatigue.unknown")}
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{reason}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            className="cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            data-fatigue="wearingOut"
            type="button"
          />
        }
      >
        <Badge className="border-transparent bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300">
          <TrendingDownIcon aria-hidden="true" />
          {t("ads.creatives.fatigue.wearingOut")}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <p className="font-medium">{t("ads.creatives.fatigue.title")}</p>
        <p>
          {t("ads.creatives.fatigue.detail", {
            last: formatMetaPercent(fatigue.lastCtr),
            previous: formatMetaPercent(fatigue.previousCtr),
            lastImpressions: fatigue.lastImpressions ?? 0,
            previousImpressions: fatigue.previousImpressions ?? 0,
            lastFrom: formatDay(locale, fatigue.windows.last.from),
            lastTo: formatDay(locale, fatigue.windows.last.to),
            previousFrom: formatDay(locale, fatigue.windows.previous.from),
            previousTo: formatDay(locale, fatigue.windows.previous.to),
          })}
        </p>
      </TooltipContent>
    </Tooltip>
  )
}

/** How many of each asset a dynamic creative holds, the kinds it has only. */
function assetSummary(
  creative: AdsCreative,
  t: ReturnType<typeof useTranslations>,
): string | null {
  const counts = creative.assetCounts
  if (!counts) {
    return null
  }
  const parts = [
    counts.images > 0
      ? t("ads.creatives.assets.images", { count: counts.images })
      : null,
    counts.videos > 0
      ? t("ads.creatives.assets.videos", { count: counts.videos })
      : null,
    counts.bodies > 0
      ? t("ads.creatives.assets.bodies", { count: counts.bodies })
      : null,
    counts.titles > 0
      ? t("ads.creatives.assets.titles", { count: counts.titles })
      : null,
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(" · ") : null
}

/** One creative: its media and text, the selected metric and the usual four, its state and trend, and a way to its ads. */
export function AdsCreativeCard({
  accountCurrency,
  adsHref,
  creative,
  revenueCurrency,
  sortKey,
}: {
  accountCurrency: string
  /** The Ads tab narrowed to this creative. */
  adsHref: string
  creative: AdsCreative
  revenueCurrency: string | null
  sortKey: CreativeSortKey
}) {
  const t = useTranslations()
  const assets = assetSummary(creative, t)
  const keys = (BASE_METRIC_KEYS as readonly CreativeSortKey[]).includes(
    sortKey,
  )
    ? BASE_METRIC_KEYS
    : [sortKey, ...BASE_METRIC_KEYS]
  return (
    <Card
      className="gap-0 overflow-hidden py-0"
      data-creative-id={creative.creativeId}
    >
      <div className="relative flex aspect-4/3 items-center justify-center overflow-hidden bg-muted">
        <CreativeThumbnail name={creative.name} url={creative.thumbnailUrl} />
        <Badge
          className="absolute start-2 top-2 bg-background/90 text-foreground"
          variant="outline"
        >
          {t(FORMAT_LABEL_KEYS[creative.format])}
        </Badge>
      </div>
      <div className="@container flex flex-1 flex-col gap-3 p-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h3
            className="line-clamp-1 font-medium"
            title={creative.name ?? creative.creativeId}
          >
            {creative.name ?? creative.creativeId}
          </h3>
          {creative.text ? (
            <p
              className="line-clamp-2 text-muted-foreground text-sm"
              title={creative.text}
            >
              {creative.text}
            </p>
          ) : null}
          {assets ? (
            <p className="text-muted-foreground text-xs">{assets}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={STATE_TONE[creative.state]}>
            {t(STATE_LABEL_KEYS[creative.state])}
          </Badge>
          <FatigueIndicator fatigue={creative.fatigue} />
        </div>
        {/* Two columns only when each fits a long amount on one line: a number is never cut or split. */}
        <dl className="grid @min-[15rem]:grid-cols-2 grid-cols-1 gap-x-3 gap-y-2">
          {keys.map((key) => (
            <MetricCell
              isSorted={key === sortKey}
              key={key}
              label={t(CREATIVE_SORT_LABEL_KEYS[key])}
              metric={creativeMetricOf(
                creative,
                key,
                accountCurrency,
                revenueCurrency,
              )}
            />
          ))}
        </dl>
        <Link
          className="mt-auto w-fit text-primary text-sm underline-offset-4 hover:underline"
          href={adsHref}
        >
          {t("ads.creatives.card.ads", { count: creative.ads.count })}
        </Link>
      </div>
    </Card>
  )
}

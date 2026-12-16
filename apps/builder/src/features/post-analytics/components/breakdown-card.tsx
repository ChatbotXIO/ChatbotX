"use client"

import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { getChannelOptionIcon } from "@/features/channel-posts/lib/post-filter-options"
import { useInboxList } from "@/features/inboxes/provider/inbox-hook"
import { ProviderAvatar } from "@/features/social-accounts/components/provider-avatar"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import { orpc } from "@/lib/orpc/query"
import { formatGain } from "../lib/analytics-format"
import { seriesChannel, seriesLabel } from "../lib/group-labels"
import {
  BREAKDOWN_LABEL_KEYS,
  METRIC_LABEL_KEYS,
  METRIC_LOWER_LABEL_KEYS,
} from "../lib/label-keys"
import type { PostAnalyticsScope } from "../lib/search-params"
import type { PostAnalyticsGroupByValue, PostMetricNameValue } from "../schema"
import {
  AnalyticsSection,
  ChoiceButtons,
  SectionEmpty,
  SectionError,
} from "./analytics-section"

type BreakdownGroup = Exclude<PostAnalyticsGroupByValue, "none">

const GROUPS: readonly BreakdownGroup[] = ["inbox", "channel"]
const SKELETON_KEYS = ["a", "b", "c", "d", "e"].slice(0, 4)

/** The gain of each channel, or of each page / account, over the range, as bars. */
export const BreakdownCard = ({
  metric,
  scope,
  workspaceId,
}: {
  metric: PostMetricNameValue
  scope: PostAnalyticsScope
  workspaceId: string
}) => {
  const t = useTranslations("posts.analytics")
  const locale = useLocale()
  const inboxes = useInboxList()
  // Page pictures: only the connected pages are listed, the others keep the channel icon.
  const destinations = usePublishDestinations(workspaceId)
  const destinationByInbox = new Map(
    flattenDestinations(destinations.data?.items ?? []).flatMap(
      (destination) =>
        destination.inboxId
          ? [[destination.inboxId, destination] as const]
          : [],
    ),
  )
  const [group, setGroup] = useState<BreakdownGroup>("inbox")
  const query = useQuery(
    orpc.postAnalyticsAPIs.privatePostAnalyticsTimeseriesAPI.queryOptions({
      input: { ...scope, groupBy: group, metric, workspaceId },
    }),
  )

  const rows = (query.data?.series ?? [])
    .map((entry) => ({
      key: entry.key,
      total: entry.points.reduce((sum, point) => sum + point.gain, 0),
    }))
    .sort((a, b) => b.total - a.total)
  const widest = rows.reduce(
    (max, row) => Math.max(max, Math.abs(row.total)),
    0,
  )

  const renderBody = () => {
    if (query.isError) {
      return (
        <SectionError
          onRetry={() => query.refetch()}
          retrying={query.isFetching}
        />
      )
    }
    if (!query.data) {
      return (
        <div className="space-y-3">
          {SKELETON_KEYS.map((key) => (
            <Skeleton className="h-8 w-full" key={key} />
          ))}
        </div>
      )
    }
    if (!query.data.available) {
      return (
        <SectionEmpty
          hint={t("kpi.notReportedHint")}
          title={t("kpi.notReported")}
        />
      )
    }
    if (rows.length === 0) {
      return <SectionEmpty title={t("breakdown.empty")} />
    }
    // One row per series: name | thin bar from the same baseline | value. On a
    // phone the name takes its own line, so the bars stay long enough to compare.
    return (
      <ul className="space-y-1">
        {rows.map((row) => {
          const channel = seriesChannel(row.key, group, inboxes)
          const ChannelIcon = channel
            ? getChannelOptionIcon(channel)
            : undefined
          const destination =
            group === "inbox" ? destinationByInbox.get(row.key) : undefined
          const label = seriesLabel(row.key, group, inboxes, {
            all: "",
            other: "",
          })
          const value = formatGain(row.total, locale)
          const share = widest > 0 ? Math.abs(row.total) / widest : 0
          return (
            <li
              className="grid grid-cols-[1fr_3.5rem] items-center gap-x-3 gap-y-1 rounded-md px-1 py-1.5 text-sm transition-colors hover:bg-muted/50 sm:grid-cols-[minmax(0,11rem)_1fr_3.5rem]"
              key={row.key}
              title={`${label}: ${value}`}
            >
              <span className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
                <span className="flex size-5 shrink-0 items-center justify-center">
                  {destination ? (
                    <ProviderAvatar
                      avatar={destination.avatar}
                      className="size-5"
                      provider={destination.provider}
                    />
                  ) : null}
                  {!destination && ChannelIcon ? (
                    <ChannelIcon className="size-4" />
                  ) : null}
                </span>
                <span className="truncate">{label}</span>
              </span>
              <span aria-hidden="true" className="h-2 rounded-e bg-muted/60">
                {share > 0 ? (
                  <span
                    className="block h-full rounded-e bg-primary"
                    style={{ width: `${share * 100}%` }}
                  />
                ) : null}
              </span>
              <span className="text-end font-medium tabular-nums">{value}</span>
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <AnalyticsSection
      action={
        <ChoiceButtons
          ariaLabel={t("breakdown.title")}
          choices={GROUPS.map((value) => ({
            label: t(BREAKDOWN_LABEL_KEYS[value]),
            value,
          }))}
          onChange={setGroup}
          value={group}
        />
      }
      description={t("breakdown.description", {
        metric: t(METRIC_LABEL_KEYS[metric]),
        metricLower: t(METRIC_LOWER_LABEL_KEYS[metric]),
      })}
      title={t("breakdown.title")}
    >
      {renderBody()}
    </AnalyticsSection>
  )
}

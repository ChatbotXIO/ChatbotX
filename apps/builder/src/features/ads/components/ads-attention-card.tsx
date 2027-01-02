"use client"

import type { AttentionItem } from "@chatbotx.io/business/ads-attention/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useInfiniteQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { StatusBadge } from "@/features/integration-google-ads/components/status-badge"
import { useNow } from "@/hooks/use-now"
import { orpc } from "@/lib/orpc/query"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import {
  ATTENTION_KINDS,
  attentionLevelKey,
  attentionReasonKey,
  reconnectHrefFor,
  sortBySeverity,
} from "../lib/attention-copy"
import { AdsAttentionActions } from "./ads-attention-actions"

const PAGE_SIZE = 50
/** Items open and close as the writers see the networks: read again every minute while the page is open. */
const POLL_MS = 60_000
const SKELETON_KEYS = ["a", "b"] as const
/** More items than this wait behind "Show all": the card must not push the report off the page. */
const COLLAPSE_ABOVE = 1

function AttentionRow({
  item,
  reconnectHref,
}: {
  item: AttentionItem
  reconnectHref: string | null
}) {
  const t = useTranslations()
  const format = useFormatter()
  const clockMs = useNow()
  const kind = ATTENTION_KINDS[item.kind]
  const accountLabel = item.adAccountName ?? item.adAccountId
  const isAccountLevel = item.subject.level === "account"
  const title = isAccountLevel
    ? accountLabel
    : (item.subject.name ?? item.subject.key)
  const context = [
    NETWORK_LABELS[item.network],
    isAccountLevel ? null : accountLabel,
    t(attentionLevelKey(item.subject.level, item.network)),
  ].filter((part): part is string => part !== null)
  const openedAtMs = Date.parse(item.openedAt)
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StatusBadge className="shrink-0" tone={kind.tone}>
            {t(kind.labelKey)}
          </StatusBadge>
          <span className="min-w-0 truncate font-medium text-sm" title={title}>
            {title}
          </span>
        </div>
        <span className="truncate text-muted-foreground text-xs">
          {context.join(" · ")}
        </span>
        <p className="text-sm">{t(attentionReasonKey(item))}</p>
        <time
          className="text-muted-foreground text-xs"
          dateTime={item.openedAt}
          title={format.dateTime(new Date(openedAtMs), {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        >
          {t("ads.attention.openedAt", {
            time: format.relativeTime(
              new Date(openedAtMs),
              new Date(Math.max(clockMs, openedAtMs)),
            ),
          })}
        </time>
      </div>
      <AdsAttentionActions items={[item]} reconnectHref={reconnectHref} />
    </li>
  )
}

/** How many items of each kind are open, in the order of `items`; "+" when later pages may hold more. */
function AttentionSummary({
  hasMore,
  items,
}: {
  hasMore: boolean
  items: readonly AttentionItem[]
}) {
  const t = useTranslations()
  const countByKind = new Map<AttentionItem["kind"], number>()
  for (const { kind } of items) {
    countByKind.set(kind, (countByKind.get(kind) ?? 0) + 1)
  }
  return (
    <ul className="order-last flex w-full flex-wrap gap-2 sm:order-none sm:w-auto">
      {[...countByKind].map(([kind, count]) => (
        <li key={kind}>
          <StatusBadge tone={ATTENTION_KINDS[kind].tone}>
            {t(ATTENTION_KINDS[kind].labelKey)} · {count}
            {hasMore ? "+" : null}
          </StatusBadge>
        </li>
      ))}
    </ul>
  )
}

/**
 * Overview's "Needs attention": every open item of the workspace
 * (`ads.listAttention`), summed up in one row until "Show all" lists them,
 * most urgent first among the pages read so far, with the action each allows.
 * A single item is listed right away. A skeleton while loading, an error with
 * retry, and nothing at all when no item is open.
 */
export function AdsAttentionCard({
  canManage,
  workspaceId,
}: {
  canManage: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const [isExpanded, setIsExpanded] = useState(false)
  const pagesQuery = useInfiniteQuery({
    ...orpc.adsAPI.listAttention.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        limit: PAGE_SIZE,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
    refetchInterval: POLL_MS,
  })
  const items = sortBySeverity(
    pagesQuery.data?.pages.flatMap((page) => page.data) ?? [],
  )
  if (pagesQuery.isSuccess && items.length === 0) {
    return null
  }
  const isCollapsible = items.length > COLLAPSE_ABOVE || pagesQuery.hasNextPage
  const isCollapsed = isCollapsible && !isExpanded
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="font-medium text-base">{t("ads.attention.title")}</h2>
          {isCollapsed ? (
            <AttentionSummary hasMore={pagesQuery.hasNextPage} items={items} />
          ) : null}
          {isCollapsible ? (
            <Button
              aria-expanded={isExpanded}
              className="ms-auto px-0"
              onClick={() => setIsExpanded((expanded) => !expanded)}
              size="sm"
              type="button"
              variant="link"
            >
              {isExpanded
                ? t("ads.attention.showLess")
                : t("ads.attention.showAll")}
            </Button>
          ) : null}
        </div>
        {pagesQuery.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            {SKELETON_KEYS.map((key) => (
              <Skeleton className="h-16" key={key} />
            ))}
          </div>
        ) : null}
        {pagesQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive text-sm" role="alert">
              {t("ads.attention.loadFailed")}
            </p>
            <Button
              disabled={pagesQuery.isFetching}
              onClick={() => pagesQuery.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {pagesQuery.isFetching ? (
                <Loader2Icon className="animate-spin" />
              ) : null}
              {t("actions.retry")}
            </Button>
          </div>
        ) : null}
        {items.length > 0 && !isCollapsed ? (
          <ul className="flex flex-col divide-y">
            {items.map((item) => (
              <AttentionRow
                item={item}
                key={item.id}
                reconnectHref={reconnectHrefFor(workspaceId, canManage)}
              />
            ))}
          </ul>
        ) : null}
        {isExpanded && pagesQuery.hasNextPage ? (
          <Button
            className="self-start"
            disabled={pagesQuery.isFetchingNextPage}
            onClick={() => pagesQuery.fetchNextPage()}
            size="sm"
            type="button"
            variant="outline"
          >
            {pagesQuery.isFetchingNextPage ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("actions.loadMore")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}

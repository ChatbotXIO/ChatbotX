"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { classifyingReason } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useBulkConnectSelection } from "../hooks/use-bulk-connect-selection"
import { useConversionDestinations } from "../hooks/use-conversions"
import { describeDestination } from "../lib/destination-label"
import { conversionsDestinationPath } from "../lib/destination-path"
import {
  CLASSIFICATION_ORDER,
  classificationDotClass,
  classificationLabelKey,
  fixActionLabelKey,
  fixActionOf,
  fixStepOf,
  reasonHelpKey,
  statusLabelKey,
} from "../lib/destination-status"
import { conversionsEventsPath } from "../lib/event-filters"
import { BulkConnectBar, BulkSelectCheckbox } from "./bulk-connect-bar"
import { SectionError } from "./section-error"

const NEEDS_ATTENTION_LIMIT = 5
const WORTH_CONNECTING_LIMIT = 5

type StatusCounts = Partial<
  Record<(typeof CLASSIFICATION_ORDER)[number], number>
>

/** "8 of 20 destinations reporting · 2 need attention …": each part opens Destinations with the same filter. */
export function StatusStrip({
  counts,
  workspaceId,
}: {
  counts: StatusCounts
  workspaceId: string
}) {
  const t = useTranslations()
  const total = CLASSIFICATION_ORDER.reduce(
    (sum, key) => sum + (counts[key] ?? 0),
    0,
  )
  return (
    <section
      aria-label={t("conversions.overview.strip.title")}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <p className="font-medium">
        {t("conversions.overview.strip.summary", {
          ready: counts.ready ?? 0,
          total,
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        {CLASSIFICATION_ORDER.map((key) => {
          const count = counts[key] ?? 0
          // Waiting and unavailable are quiet states: shown only when present.
          if (count === 0 && (key === "waiting" || key === "unavailable")) {
            return null
          }
          return (
            <Link
              className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors hover:bg-muted"
              href={conversionsDestinationPath(workspaceId, undefined, {
                classification: key,
              })}
              key={key}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-full",
                  classificationDotClass[key],
                )}
              />
              <span className="font-semibold tabular-nums">{count}</span>
              {t(classificationLabelKey[key])}
            </Link>
          )
        })}
      </div>
    </section>
  )
}

function NeedsAttentionRow({
  item,
  workspaceId,
}: {
  item: ConversionDestinationItem
  workspaceId: string
}) {
  const t = useTranslations()
  const reason = classifyingReason(item.setup)
  const fix = fixActionOf(item.setup)
  const help = reason ? reasonHelpKey[reason] : null
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-medium">
          {describeDestination(t, item)}
        </span>
        <span className="text-sm">{t(statusLabelKey(item.setup))}</span>
        {help ? (
          <span className="text-muted-foreground text-xs">{t(help)}</span>
        ) : null}
        {item.adCustomers7d > 0 ? (
          <span className="text-muted-foreground text-xs">
            {t("conversions.overview.attention.adCustomers", {
              count: item.adCustomers7d,
            })}
          </span>
        ) : null}
      </div>
      {fix ? (
        <Button
          nativeButton={false}
          render={
            <Link
              href={
                // Failing events are read in Events, not fixed in a setup step.
                fix === "viewEvents"
                  ? conversionsEventsPath(workspaceId, {
                      destinations: [item.destinationKey],
                      status: "failed",
                    })
                  : conversionsDestinationPath(
                      workspaceId,
                      item.destinationKey,
                      {
                        step: fixStepOf(item.setup) ?? undefined,
                      },
                    )
              }
            />
          }
          size="sm"
        >
          {t(fixActionLabelKey[fix])}
        </Button>
      ) : null}
    </li>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-3 py-2">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  )
}

/** Only destinations whose events are lost or misrouted; hidden when there are none. */
export function NeedsAttention({
  total,
  workspaceId,
}: {
  total: number | null
  workspaceId: string
}) {
  const t = useTranslations()
  const query = useConversionDestinations({
    classification: "needsAttention",
    sort: "operational",
    limit: NEEDS_ATTENTION_LIMIT,
  })
  const items = query.data?.pages[0]?.data ?? []
  const hasMore = Boolean(query.data?.pages[0]?.nextCursor)

  if (query.isError) {
    return (
      <SectionError
        onRetry={() => query.refetch()}
        title={t("conversions.status.needsAttention")}
      />
    )
  }
  if (!query.isPending && items.length === 0) {
    return null
  }
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="font-semibold">
        {t("conversions.status.needsAttention")}
      </h2>
      {query.isPending ? (
        <ListSkeleton />
      ) : (
        <ul className="divide-y">
          {items.map((item) => (
            <NeedsAttentionRow
              item={item}
              key={item.destinationKey}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      )}
      {hasMore ? (
        <Button
          className="mt-2"
          nativeButton={false}
          render={
            <Link
              href={conversionsDestinationPath(workspaceId, undefined, {
                classification: "needsAttention",
              })}
            />
          }
          size="sm"
          variant="ghost"
        >
          {/* Without a count the page size is not a total, so the label names none. */}
          {total === null
            ? t("conversions.overview.worth.viewAll")
            : t("conversions.overview.viewAll", { count: total })}
          <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
        </Button>
      ) : null}
    </section>
  )
}

/** Unconnected Messenger, Instagram and WhatsApp destinations that already have customers from ads. */
export function WorthConnecting({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const bulk = useBulkConnectSelection()
  const query = useConversionDestinations({
    classification: "notConnected",
    platform: "meta",
    hasAdCustomers: true,
    sort: "adCustomers",
    limit: WORTH_CONNECTING_LIMIT,
  })
  const items = query.data?.pages[0]?.data ?? []
  const hasMore = Boolean(query.data?.pages[0]?.nextCursor)

  if (query.isError) {
    return (
      <SectionError
        onRetry={() => query.refetch()}
        title={t("conversions.overview.worth.title")}
      />
    )
  }
  if (!query.isPending && items.length === 0) {
    return null
  }
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="font-semibold">{t("conversions.overview.worth.title")}</h2>
      <p className="text-muted-foreground text-sm">
        {t("conversions.overview.worth.description")}
      </p>
      {query.isPending ? (
        <ListSkeleton />
      ) : (
        <ul className="divide-y">
          {items.map((item) => (
            <li
              className="flex flex-wrap items-center justify-between gap-3 py-3"
              key={item.destinationKey}
            >
              <div className="flex min-w-0 items-center gap-2">
                <BulkSelectCheckbox item={item} state={bulk} />
                <span className="truncate font-medium">
                  {describeDestination(t, item)}
                </span>
                <Badge variant="secondary">
                  {t("conversions.overview.worth.adCustomers", {
                    count: item.adCustomers30d,
                  })}
                </Badge>
              </div>
              <Button
                nativeButton={false}
                render={
                  <Link
                    href={conversionsDestinationPath(
                      workspaceId,
                      item.destinationKey,
                      { step: "connect" },
                    )}
                  />
                }
                size="sm"
                variant="secondary"
              >
                {t("actions.connect")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {hasMore ? (
        <Button
          className="mt-2"
          nativeButton={false}
          render={
            <Link
              href={conversionsDestinationPath(workspaceId, undefined, {
                classification: "notConnected",
              })}
            />
          }
          size="sm"
          variant="ghost"
        >
          {t("conversions.overview.worth.viewAll")}
          <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
        </Button>
      ) : null}
      <BulkConnectBar state={bulk} />
    </section>
  )
}

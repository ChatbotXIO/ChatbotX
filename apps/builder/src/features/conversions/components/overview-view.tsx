"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { useConversionsOverview } from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { conversionsDestinationPath } from "../lib/destination-path"
import {
  conversionsEventsPath,
  DEFAULT_EVENT_RANGE_DAYS,
  EVENT_RANGE_DAYS,
  type EventRangeDays,
} from "../lib/event-filters"
import { platformLabelKey } from "../lib/labels"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { FilterSelect } from "./filter-select"
import { OverviewDestinationFilter } from "./overview-destination-filter"
import {
  DailyChart,
  ResultsCards,
  ResultsSkeleton,
  ResultsTables,
} from "./overview-results"
import {
  NeedsAttention,
  StatusStrip,
  WorthConnecting,
} from "./overview-sections"
import { SectionError } from "./section-error"
import { SendEventDialog } from "./send-event-dialog"

const PLATFORMS = ["all", "meta", "google"] as const
type PlatformFilter = (typeof PLATFORMS)[number]

function Filters({
  days,
  onDays,
  platform,
  onPlatform,
  destinations,
  onDestinations,
}: {
  destinations: string[]
  onDestinations: (next: string[]) => void
  days: EventRangeDays
  onDays: (days: EventRangeDays) => void
  platform: PlatformFilter
  onPlatform: (platform: PlatformFilter) => void
}) {
  const t = useTranslations()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label={t("conversions.overview.filters.range")}
        onChange={(next) => {
          const value = EVENT_RANGE_DAYS.find(
            (option) => String(option) === next,
          )
          if (value) {
            onDays(value)
          }
        }}
        options={EVENT_RANGE_DAYS.map((value) => ({
          value: String(value),
          label: t("conversions.overview.filters.days", { count: value }),
        }))}
        value={String(days)}
      />
      <FilterSelect
        label={t("conversions.overview.filters.platform")}
        onChange={onPlatform}
        options={PLATFORMS.map((value) => ({
          value,
          label: t(platformLabelKey[value]),
        }))}
        value={platform}
      />
      <OverviewDestinationFilter
        onChange={onDestinations}
        value={destinations}
      />
    </div>
  )
}

export function OverviewView() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const [sending, setSending] = useState(false)
  const [days, setDays] = useState<EventRangeDays>(DEFAULT_EVENT_RANGE_DAYS)
  const [platform, setPlatform] = useState<PlatformFilter>("all")
  const [destinations, setDestinations] = useState<string[]>([])
  const overview = useConversionsOverview({
    // The server counts the days in the workspace time zone, not the browser's.
    rangeDays: days,
    platform: platform === "all" ? undefined : platform,
    destinationKeys: destinations.length > 0 ? destinations : undefined,
  })
  const data = overview.data
  // The strip counts come with the overview (one classification read per load);
  // null when that part failed, which `sources` reports.
  const counts = data?.destinationStatus ?? null
  const hasConnected = (data?.connectedDestinations ?? 0) > 0
  const failedParts =
    data?.sources.filter(
      (part) => part.part !== "destinations" && part.status === "error",
    ) ?? []
  // Results stay out only when destinations are known to be none; an unknown
  // count never hides figures that did load.
  const showResults =
    data !== undefined && (data.connectedDestinations === null || hasConnected)

  // The Events page opens on this view's period, platform and destinations.
  const eventScope = {
    range: days,
    platform: platform === "all" ? undefined : platform,
    destinations: destinations.length > 0 ? destinations : undefined,
  }
  const eventLinks = {
    all: conversionsEventsPath(workspaceId, eventScope),
    failed: conversionsEventsPath(workspaceId, {
      ...eventScope,
      status: "failed",
    }),
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-bold text-xl">{t("conversions.tabs.overview")}</h1>
        <div className="flex flex-col items-end gap-1">
          <Button
            disabled={writeReason !== null}
            onClick={() => setSending(true)}
            type="button"
            variant="outline"
          >
            {t("conversions.events.sendEvent")}
          </Button>
          <DisabledReasonHint reason={writeReason} />
        </div>
        <Filters
          days={days}
          destinations={destinations}
          onDays={setDays}
          onDestinations={setDestinations}
          onPlatform={setPlatform}
          platform={platform}
        />
      </header>

      {overview.isPending ? <Skeleton className="h-24 w-full" /> : null}
      {overview.isError ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.overview.strip.title")}
        />
      ) : null}
      {data && counts ? (
        <StatusStrip counts={counts} workspaceId={workspaceId} />
      ) : null}
      {data && !counts ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.overview.strip.title")}
        />
      ) : null}

      {counts && !hasConnected ? (
        <section className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
          <h2 className="font-semibold text-lg">
            {t("conversions.overview.empty.title")}
          </h2>
          <p className="max-w-prose text-muted-foreground text-sm">
            {t("conversions.overview.empty.description")}
          </p>
          <Button
            nativeButton={false}
            render={<Link href={conversionsDestinationPath(workspaceId)} />}
          >
            {t("conversions.overview.empty.connect")}
          </Button>
        </section>
      ) : null}

      <NeedsAttention
        total={counts?.needsAttention ?? 0}
        workspaceId={workspaceId}
      />
      <WorthConnecting workspaceId={workspaceId} />

      {overview.isPending ? <ResultsSkeleton /> : null}
      {overview.isError ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.overview.results.title")}
        />
      ) : null}
      {data && showResults ? (
        <section
          aria-label={t("conversions.overview.results.title")}
          className="flex flex-col gap-3"
        >
          <h2 className="font-semibold">
            {t("conversions.overview.results.title")}
          </h2>
          {failedParts.length > 0 ? (
            <SectionError
              onRetry={() => overview.refetch()}
              title={t("conversions.overview.results.partial")}
            />
          ) : null}
          <ResultsCards eventLinks={eventLinks} overview={data} />
          <DailyChart series={data.series} />
          <ResultsTables overview={data} />
        </section>
      ) : null}
      {sending ? <SendEventDialog onClose={() => setSending(false)} /> : null}
    </div>
  )
}

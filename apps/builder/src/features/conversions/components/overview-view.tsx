"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { FilterSelect } from "@/components/filter-select"
import { useWorkspaceId } from "@/hooks/routing"
import { useConversionsOverview } from "../hooks/use-conversions"
import { conversionsDestinationPath } from "../lib/destination-path"
import {
  conversionsEventsPath,
  DEFAULT_EVENT_RANGE_DAYS,
  EVENT_RANGE_DAYS,
  type EventRangeDays,
} from "../lib/event-filters"
import { platformLabelKey } from "../lib/labels"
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

const PLATFORMS = ["all", "meta", "google", "tiktok"] as const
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

/** The period, platform and destinations a view reads, with the overview they load and the Events links scoped to them. */
function useOverviewScope() {
  const workspaceId = useWorkspaceId()
  const [days, setDays] = useState<EventRangeDays>(DEFAULT_EVENT_RANGE_DAYS)
  const [platform, setPlatform] = useState<PlatformFilter>("all")
  const [destinations, setDestinations] = useState<string[]>([])
  const overview = useConversionsOverview({
    // The server counts the days in the workspace time zone, not the browser's.
    rangeDays: days,
    platform: platform === "all" ? undefined : platform,
    destinationKeys: destinations.length > 0 ? destinations : undefined,
  })
  // The Events page opens on this view's period, platform and destinations.
  const eventScope = {
    range: days,
    platform: platform === "all" ? undefined : platform,
    destinations: destinations.length > 0 ? destinations : undefined,
  }
  return {
    overview,
    eventLinks: {
      all: conversionsEventsPath(workspaceId, eventScope),
      failed: conversionsEventsPath(workspaceId, {
        ...eventScope,
        status: "failed",
      }),
    },
    filters: (
      <Filters
        days={days}
        destinations={destinations}
        onDays={setDays}
        onDestinations={setDestinations}
        onPlatform={setPlatform}
        platform={platform}
      />
    ),
  }
}

type OverviewScope = ReturnType<typeof useOverviewScope>

/** Whether at least one destination is connected; null while unknown (never hides figures that did load). */
const connectedState = (data: OverviewScope["overview"]["data"]) =>
  data?.connectedDestinations === null || data === undefined
    ? null
    : data.connectedDestinations > 0

/** Nothing connected yet: one way forward instead of empty charts. */
function ConnectFirst({ data }: { data: OverviewScope["overview"]["data"] }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  // Shown only once the destination counts are known.
  if (!data?.destinationStatus || connectedState(data) !== false) {
    return null
  }
  return (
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
  )
}

/** Sent, failed, purchases, leads and value for the chosen period, with the daily chart and the by-event / by-source tables. */
function Results({
  overview,
  eventLinks,
  heading,
}: Omit<OverviewScope, "filters"> & {
  /** Shown above the figures where they sit under other sections (Overview). */
  heading?: ReactNode
}) {
  const t = useTranslations()
  const data = overview.data
  const failedParts =
    data?.sources.filter(
      (part) => part.part !== "destinations" && part.status === "error",
    ) ?? []
  return (
    <>
      {overview.isPending ? <ResultsSkeleton /> : null}
      {overview.isError ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.overview.results.title")}
        />
      ) : null}
      {data && connectedState(data) !== false ? (
        <section
          aria-label={t("conversions.overview.results.title")}
          className="flex flex-col gap-3"
        >
          {heading}
          {/* A part that could not be read is reported, never shown as zero. */}
          {failedParts.length > 0 ? (
            <SectionError
              onRetry={() => overview.refetch()}
              title={t("conversions.overview.results.partial")}
            />
          ) : (
            <>
              <ResultsCards eventLinks={eventLinks} overview={data} />
              <DailyChart series={data.series} />
              <ResultsTables overview={data} />
            </>
          )}
        </section>
      ) : null}
    </>
  )
}

function Header({
  title,
  children,
}: {
  title: ReactNode
  children: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      {title}
      {children}
    </header>
  )
}

/** Conversions › Overview: how the destinations stand, what to fix or connect, then the results. */
export function OverviewView() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const scope = useOverviewScope()
  const { overview } = scope
  const data = overview.data
  // The strip counts come with the overview (one classification read per load);
  // null when that part failed, which `sources` reports.
  const counts = data?.destinationStatus ?? null

  return (
    <div className="flex flex-col gap-4">
      <Header
        title={
          <h1 className="font-bold text-xl">
            {t("conversions.tabs.overview")}
          </h1>
        }
      >
        {scope.filters}
      </Header>
      {overview.isPending ? <Skeleton className="h-24 w-full" /> : null}
      {overview.isError || (data && !counts) ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.overview.strip.title")}
        />
      ) : null}
      {counts ? (
        <StatusStrip counts={counts} workspaceId={workspaceId} />
      ) : null}
      <ConnectFirst data={data} />
      <NeedsAttention
        total={counts?.needsAttention ?? null}
        workspaceId={workspaceId}
      />
      <WorthConnecting workspaceId={workspaceId} />
      <Results
        eventLinks={scope.eventLinks}
        heading={
          <h2 className="font-semibold">
            {t("conversions.overview.results.title")}
          </h2>
        }
        overview={overview}
      />
    </div>
  )
}

/** Analytics › Conversions: only the figures of Overview; the dashboard's section select already names it. */
export function ConversionsStatsView() {
  const scope = useOverviewScope()

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">{scope.filters}</div>
      <ConnectFirst data={scope.overview.data} />
      <Results eventLinks={scope.eventLinks} overview={scope.overview} />
    </div>
  )
}

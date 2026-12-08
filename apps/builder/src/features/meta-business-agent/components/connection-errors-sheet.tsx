"use client"

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@chatbotx.io/ui/components/ui/tabs"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import type { ConnectorLogs } from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { OptionSelect, type SelectOption } from "./option-select"

type LogView = "summary" | "events"
type LogRange = "day" | "week"

const HOUR_MS = 3_600_000
// Meta accepts a start at most 7 days back: stay ten minutes inside it, so a
// refetch while the sheet stays open still falls in the window.
const RANGE_MS = {
  day: 24 * HOUR_MS,
  week: 7 * 24 * HOUR_MS - 10 * 60_000,
} as const satisfies Record<LogRange, number>
const SUMMARY_TOP_N = 20
const EVENTS_LIMIT = 100
const PERCENT = 100
const NO_DATA = "—"

const humanize = (code: string): string => {
  const text = code.replaceAll("_", " ").toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

type LogsStatsProps = { stats: NonNullable<ConnectorLogs["stats"]> }

function LogsStats({ stats }: LogsStatsProps) {
  const t = useTranslations()
  // With no calls there is no rate or latency to show.
  const hasCalls = stats.startCount > 0
  const cells = [
    {
      label: t("metaBusinessAgent.logs.calls"),
      value: String(stats.startCount),
    },
    {
      label: t("metaBusinessAgent.logs.succeeded"),
      value: hasCalls ? `${Math.round(stats.successRate * PERCENT)}%` : NO_DATA,
    },
    {
      label: t("metaBusinessAgent.logs.slowest"),
      value: hasCalls
        ? t("metaBusinessAgent.logs.seconds", {
            value: Math.round(stats.p95LatencySeconds * 10) / 10,
          })
        : NO_DATA,
    },
  ]
  return (
    <div className="grid grid-cols-3 gap-2">
      {cells.map((cell) => (
        <div className="rounded-md border p-2" key={cell.label}>
          <div className="text-muted-foreground text-xs">{cell.label}</div>
          <div className="font-semibold text-base">{cell.value}</div>
        </div>
      ))}
    </div>
  )
}

type ConnectionErrorsSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  /** Logs are admin-only: nothing is fetched or shown otherwise. */
  canManage: boolean
  connectorId: string
  connectorName: string
}

/** Calls the AI made to a connection and why some failed: a summary by cause, or the single failed calls. */
export function ConnectionErrorsSheet({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
  connectorId,
  connectorName,
}: ConnectionErrorsSheetProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const [view, setView] = useState<LogView>("summary")
  const [range, setRange] = useState<LogRange>("day")
  // Stable per range: a new Date on every render would refetch endlessly.
  // biome-ignore lint/correctness/useExhaustiveDependencies: recomputed when the sheet opens or the range changes
  const since = useMemo(
    () => new Date(Date.now() - RANGE_MS[range]),
    [range, open],
  )

  const logs = useQuery(
    orpc.metaBusinessAgentAPIs.getConnectorLogs.queryOptions({
      enabled: open && canManage && connectorId !== "",
      // `since` is fixed at open: a refetch on focus hours later would leave the 7-day window.
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      input: {
        workspaceId,
        inboxId,
        connectorId,
        since,
        view,
        topN: view === "summary" ? SUMMARY_TOP_N : undefined,
        includeStats: view === "summary" ? "true" : undefined,
        limit: view === "events" ? EVENTS_LIMIT : undefined,
      },
    }),
  )

  if (!canManage) {
    return null
  }
  const rangeOptions: SelectOption<LogRange>[] = [
    { value: "day", label: t("metaBusinessAgent.logs.ranges.day") },
    { value: "week", label: t("metaBusinessAgent.logs.ranges.week") },
  ]
  const entries = logs.data?.entries ?? []
  const stats = logs.data?.stats ?? null
  const isEmpty =
    logs.data !== undefined &&
    entries.length === 0 &&
    !(stats && stats.startCount > 0)

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {t("metaBusinessAgent.logs.title", { name: connectorName })}
          </SheetTitle>
          <SheetDescription>
            {t("metaBusinessAgent.logs.description")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex items-center gap-2 px-4">
          <Tabs
            onValueChange={(next) =>
              setView(next === "events" ? "events" : "summary")
            }
            value={view}
          >
            <TabsList className="px-3">
              <TabsTrigger className="py-2" value="summary">
                {t("metaBusinessAgent.logs.summary")}
              </TabsTrigger>
              <TabsTrigger className="py-2" value="events">
                {t("metaBusinessAgent.logs.events")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <OptionSelect
            ariaLabel={t("metaBusinessAgent.logs.range")}
            className="ms-auto"
            onChange={setRange}
            options={rangeOptions}
            value={range}
          />
        </div>
        <div className="flex flex-col gap-3 px-4 pb-4">
          {logs.isPending ? <Skeleton className="h-24 w-full" /> : null}
          {logs.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(logs.error)}
            </p>
          ) : null}
          {view === "summary" && stats ? <LogsStats stats={stats} /> : null}
          {isEmpty ? (
            <p className="text-muted-foreground text-sm">
              {t("metaBusinessAgent.logs.empty")}
            </p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {entries.map((entry, index) => (
              <li
                className="flex flex-col gap-0.5 rounded-md border px-3 py-2"
                // biome-ignore lint/suspicious/noArrayIndexKey: log entries have no id
                key={index}
              >
                <span className="font-medium text-sm">
                  {entry.failureCode
                    ? humanize(entry.failureCode)
                    : t("metaBusinessAgent.logs.unknownFailure")}
                  {view === "summary" && entry.occurrences !== null
                    ? ` · ${t("metaBusinessAgent.logs.times", { count: entry.occurrences })}`
                    : null}
                </span>
                <span className="break-words text-muted-foreground text-xs">
                  {[
                    entry.toolName,
                    view === "summary" ? entry.lastSeen : entry.eventTime,
                    entry.errorMessage,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {entry.truncated ? (
                  <span className="text-muted-foreground text-xs">
                    {t("metaBusinessAgent.logs.truncated")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.logs.lagNote")}
          </p>
        </div>
      </SheetContent>
    </Sheet>
  )
}

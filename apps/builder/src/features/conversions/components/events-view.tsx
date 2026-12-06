"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { SendIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useQueryState } from "nuqs"
import { useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useConversionEvents } from "../hooks/use-conversions"
import { useEventFilters } from "../hooks/use-event-filters"
import { disabledReasonFor } from "../lib/access"
import { isSearchRefused } from "../lib/event-errors"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { EventDetailDrawer } from "./event-detail-drawer"
import { EventsFilters } from "./events-filters"
import { EventsList } from "./events-list"
import { SectionError } from "./section-error"
import { SendEventDialog } from "./send-event-dialog"

const SEARCH_DEBOUNCE_MS = 300
const PAGE_SIZE = 30
const SKELETON_ROWS = ["a", "b", "c", "d", "e"]

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      {SKELETON_ROWS.map((key) => (
        <Skeleton className="h-14 w-full" key={key} />
      ))}
    </div>
  )
}

export function EventsView() {
  const t = useTranslations()
  const access = useConversionsAccess()
  const filterState = useEventFilters()
  const { filters, activeCount, clear } = filterState
  const [eventId, setEventId] = useQueryState("event")
  const [sending, setSending] = useState(false)
  const search = useDebouncedValue((filters.q ?? "").trim(), SEARCH_DEBOUNCE_MS)
  const events = useConversionEvents({
    platform: filters.platform,
    destinationKeys: filters.destinations,
    importId: filters.importId,
    ruleId: filters.ruleId,
    event: filters.kind,
    source: filters.source,
    status: filters.status,
    search: search || undefined,
    // The server counts the days in the workspace time zone, as Overview does.
    rangeDays: filters.range,
    limit: PAGE_SIZE,
  })
  const items = events.data?.pages.flatMap((page) => page.data) ?? []
  const writeReason = disabledReasonFor(access, "write")

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-bold text-xl">{t("conversions.tabs.events")}</h1>
        <div className="flex flex-col items-end gap-1">
          <Button
            disabled={writeReason !== null}
            onClick={() => setSending(true)}
            type="button"
          >
            <SendIcon aria-hidden="true" />
            {t("conversions.events.sendEvent")}
          </Button>
          <DisabledReasonHint reason={writeReason} />
        </div>
      </header>

      <EventsFilters {...filterState} />

      {events.isPending ? <ListSkeleton /> : null}
      {events.isError ? (
        <SectionError
          onRetry={() => events.refetch()}
          title={t(
            isSearchRefused(events.error)
              ? "conversions.events.searchRefused"
              : "conversions.tabs.events",
          )}
        />
      ) : null}
      {events.isSuccess && items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">
            {t(
              activeCount > 0
                ? "conversions.events.filteredEmpty"
                : "conversions.events.empty.title",
            )}
          </p>
          {activeCount > 0 ? (
            <Button onClick={clear} type="button" variant="outline">
              {t("conversions.destinations.clearFilters")}
            </Button>
          ) : (
            <>
              <p className="max-w-prose text-muted-foreground text-sm">
                {t("conversions.events.empty.description")}
              </p>
              <Button
                disabled={writeReason !== null}
                onClick={() => setSending(true)}
                type="button"
              >
                {t("conversions.events.sendEvent")}
              </Button>
              <DisabledReasonHint reason={writeReason} />
            </>
          )}
        </div>
      ) : null}
      {items.length > 0 ? (
        <EventsList items={items} onOpen={setEventId} />
      ) : null}
      {events.hasNextPage ? (
        <Button
          className="self-center"
          disabled={events.isFetchingNextPage}
          onClick={() => events.fetchNextPage()}
          type="button"
          variant="outline"
        >
          {t("actions.loadMore")}
        </Button>
      ) : null}

      {eventId ? (
        <EventDetailDrawer
          eventId={eventId}
          onClose={() => setEventId(null)}
          onOpenEvent={setEventId}
        />
      ) : null}
      {sending ? <SendEventDialog onClose={() => setSending(false)} /> : null}
    </div>
  )
}

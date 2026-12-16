"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { FilterSelect } from "@/components/filter-select"
import type { EventFilterState } from "../hooks/use-event-filters"
import { statusFilterLabelKey } from "../lib/event-display"
import {
  EVENT_PLATFORMS,
  EVENT_RANGE_DAYS,
  EVENT_SOURCES,
  EVENT_STATUSES,
  FILTERABLE_EVENTS,
} from "../lib/event-filters"
import { eventLabelKey, platformLabelKey, sourceLabelKey } from "../lib/labels"
import { OverviewDestinationFilter } from "./overview-destination-filter"

const ALL = "all"

type FilterControlsProps = Pick<EventFilterState, "filters" | "set">

/** The five dropdowns and the destination picker; one body for the desktop bar and the mobile sheet. */
function FilterControls({ filters, set }: FilterControlsProps) {
  const t = useTranslations()
  return (
    <>
      <FilterSelect
        label={t("conversions.overview.filters.range")}
        onChange={(next) => {
          const days = EVENT_RANGE_DAYS.find(
            (option) => String(option) === next,
          )
          if (days) {
            set.range(days)
          }
        }}
        options={EVENT_RANGE_DAYS.map((days) => ({
          value: String(days),
          label: t("conversions.overview.filters.days", { count: days }),
        }))}
        value={String(filters.range)}
      />
      <FilterSelect
        label={t("conversions.overview.filters.platform")}
        onChange={(next) =>
          set.platform(EVENT_PLATFORMS.find((value) => value === next) ?? null)
        }
        options={[
          {
            value: ALL,
            label: t(platformLabelKey.all),
          },
          ...EVENT_PLATFORMS.map((value) => ({
            value,
            label: t(platformLabelKey[value]),
          })),
        ]}
        value={filters.platform ?? ALL}
      />
      <OverviewDestinationFilter
        onChange={set.destinations}
        value={filters.destinations ?? []}
      />
      <FilterSelect
        label={t("conversions.events.columns.source")}
        onChange={(next) =>
          set.source(EVENT_SOURCES.find((value) => value === next) ?? null)
        }
        options={[
          { value: ALL, label: t("conversions.events.filters.sourceAll") },
          ...EVENT_SOURCES.map((value) => ({
            value,
            label: t(sourceLabelKey[value]),
          })),
        ]}
        value={filters.source ?? ALL}
      />
      <FilterSelect
        label={t("conversions.events.columns.event")}
        onChange={(next) =>
          set.kind(FILTERABLE_EVENTS.find((value) => value === next) ?? null)
        }
        options={[
          { value: ALL, label: t("conversions.events.filters.eventAll") },
          ...FILTERABLE_EVENTS.map((value) => ({
            value,
            label: t(eventLabelKey[value]),
          })),
        ]}
        value={filters.kind ?? ALL}
      />
      <FilterSelect
        label={t("conversions.events.columns.status")}
        onChange={(next) =>
          set.status(EVENT_STATUSES.find((value) => value === next) ?? null)
        }
        options={[
          { value: ALL, label: t("conversions.events.filters.statusAll") },
          ...EVENT_STATUSES.map((value) => ({
            value,
            label: t(statusFilterLabelKey[value]),
          })),
        ]}
        value={filters.status ?? ALL}
      />
    </>
  )
}

/** The import or Auto send rule the list is narrowed to (a link from Sources sets it), each with its own way out. */
function OriginChips({ filters, set }: FilterControlsProps) {
  const t = useTranslations()
  const chips = [
    {
      key: "importId",
      active: filters.importId !== undefined,
      label: t("conversions.events.filters.importChip"),
      remove: () => set.importId(null),
    },
    {
      key: "ruleId",
      active: filters.ruleId !== undefined,
      label: t("conversions.events.filters.ruleChip"),
      remove: () => set.ruleId(null),
    },
  ].filter((chip) => chip.active)
  if (chips.length === 0) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <Badge className="gap-1" key={chip.key} variant="secondary">
          {chip.label}
          <button
            aria-label={t("conversions.events.filters.removeChip", {
              name: chip.label,
            })}
            className="rounded-full hover:bg-foreground/10"
            onClick={chip.remove}
            type="button"
          >
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        </Badge>
      ))}
    </div>
  )
}

/**
 * Search and filters of the events list. From `sm` up the dropdowns sit in one
 * bar; on a phone they open in a sheet whose button carries the number of
 * filters that narrow the list.
 */
export function EventsFilters({
  filters,
  set,
  activeCount,
  clear,
}: EventFilterState) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  // Typing must not wait for the URL round trip: the box keeps its own text and reports each change.
  const [text, setText] = useState(filters.q ?? "")
  // "Clear filters" (here or in the empty state) resets the URL; the box follows it.
  useEffect(() => {
    setText(filters.q ?? "")
  }, [filters.q])

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            aria-label={t("conversions.events.search")}
            className="ps-8"
            onChange={(event) => {
              setText(event.target.value)
              set.q(event.target.value)
            }}
            placeholder={t("conversions.events.search")}
            value={text}
          />
        </div>
        <Button
          className="sm:hidden"
          onClick={() => setOpen(true)}
          type="button"
          variant="outline"
        >
          <SlidersHorizontalIcon aria-hidden="true" />
          {t("conversions.events.filters.title")}
          {activeCount > 0 ? <Badge>{activeCount}</Badge> : null}
        </Button>
        {activeCount > 0 ? (
          <Button
            className="max-sm:hidden"
            onClick={clear}
            type="button"
            variant="ghost"
          >
            {t("conversions.destinations.clearFilters")}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:hidden">
        <FilterControls filters={filters} set={set} />
      </div>
      <OriginChips filters={filters} set={set} />
      <Sheet onOpenChange={setOpen} open={open}>
        <SheetContent className="max-h-[85vh] overflow-y-auto" side="bottom">
          <SheetHeader>
            <SheetTitle>{t("conversions.events.filters.title")}</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col items-stretch gap-3 px-4 pb-6">
            <FilterControls filters={filters} set={set} />
            <Button
              disabled={activeCount === 0}
              onClick={clear}
              type="button"
              variant="outline"
            >
              {t("conversions.destinations.clearFilters")}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

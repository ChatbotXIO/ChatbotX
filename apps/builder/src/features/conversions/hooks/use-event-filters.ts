import {
  parseAsArrayOf,
  parseAsString,
  parseAsStringEnum,
  useQueryState,
} from "nuqs"
import {
  DEFAULT_EVENT_RANGE_DAYS,
  EVENT_PLATFORMS,
  EVENT_RANGE_DAYS,
  EVENT_SOURCES,
  EVENT_STATUSES,
  type EventFilters,
  type EventRangeDays,
  FILTERABLE_EVENTS,
} from "../lib/event-filters"

const RANGE_VALUES = EVENT_RANGE_DAYS.map(String)

type FilterSetters = {
  [Name in keyof EventFilters]-?: (
    value: NonNullable<EventFilters[Name]> | null,
  ) => void
}

export type EventFilterState = {
  filters: EventFilters & { range: EventRangeDays }
  /** How many filters narrow the list (the date range is a view, not a filter). */
  activeCount: number
  set: FilterSetters
  clear: () => void
}

/** The events list's filters, held in the page URL so a filtered view can be shared and reloaded. */
export function useEventFilters(): EventFilterState {
  const [platform, setPlatform] = useQueryState(
    "platform",
    parseAsStringEnum([...EVENT_PLATFORMS]),
  )
  const [destinations, setDestinations] = useQueryState(
    "destination",
    parseAsArrayOf(parseAsString),
  )
  const [source, setSource] = useQueryState(
    "source",
    parseAsStringEnum([...EVENT_SOURCES]),
  )
  const [kind, setKind] = useQueryState(
    "kind",
    parseAsStringEnum([...FILTERABLE_EVENTS]),
  )
  const [status, setStatus] = useQueryState(
    "status",
    parseAsStringEnum([...EVENT_STATUSES]),
  )
  const [range, setRange] = useQueryState(
    "range",
    parseAsStringEnum(RANGE_VALUES).withDefault(
      String(DEFAULT_EVENT_RANGE_DAYS),
    ),
  )
  const [q, setQ] = useQueryState("q", parseAsString.withDefault(""))
  const [importId, setImportId] = useQueryState("importId")
  const [ruleId, setRuleId] = useQueryState("ruleId")

  const rangeDays = EVENT_RANGE_DAYS.find((days) => String(days) === range)
  const filters: EventFilterState["filters"] = {
    platform: platform ?? undefined,
    destinations: destinations ?? undefined,
    source: source ?? undefined,
    kind: kind ?? undefined,
    status: status ?? undefined,
    range: rangeDays ?? DEFAULT_EVENT_RANGE_DAYS,
    q: q || undefined,
    importId: importId ?? undefined,
    ruleId: ruleId ?? undefined,
  }

  return {
    filters,
    activeCount: [
      platform,
      destinations?.length ? destinations : null,
      source,
      kind,
      status,
      q,
      importId,
      ruleId,
    ].filter(Boolean).length,
    set: {
      platform: setPlatform,
      destinations: (keys) => setDestinations(keys?.length ? keys : null),
      source: setSource,
      kind: setKind,
      status: setStatus,
      range: (days) => setRange(days === null ? null : String(days)),
      q: (term) => setQ(term || null),
      importId: setImportId,
      ruleId: setRuleId,
    },
    clear: () => {
      setPlatform(null)
      setDestinations(null)
      setSource(null)
      setKind(null)
      setStatus(null)
      setQ(null)
      setImportId(null)
      setRuleId(null)
    },
  }
}

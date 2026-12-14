import type { ConversionEventItem } from "@chatbotx.io/business"
import {
  type ConversionEventPlatform,
  type ConversionStatus,
  conversionFilterSources,
} from "@chatbotx.io/database/partials"
import { conversionsBasePath } from "./destination-path"

/** The seven events a seller can report, in the order every picker lists them. */
export const REPORTABLE_EVENTS = [
  "purchase",
  "lead",
  "orderCreated",
  "orderShipped",
  "orderDelivered",
  "orderCanceled",
  "orderReturned",
] as const satisfies readonly ConversionEventItem["event"][]
export type ReportableEvent = (typeof REPORTABLE_EVENTS)[number]

/** The events the list can be filtered by: the seven and every free-named one ("Other"). */
export const FILTERABLE_EVENTS = [
  ...REPORTABLE_EVENTS,
  "custom",
] as const satisfies readonly ConversionEventItem["event"][]
type FilterableEvent = (typeof FILTERABLE_EVENTS)[number]

export const EVENT_RANGE_DAYS = [7, 30, 90] as const
export type EventRangeDays = (typeof EVENT_RANGE_DAYS)[number]
export const DEFAULT_EVENT_RANGE_DAYS: EventRangeDays = 30

export const EVENT_PLATFORMS = [
  "meta",
  "google",
  "tiktok",
] as const satisfies readonly ConversionEventPlatform[]

export const EVENT_SOURCES = conversionFilterSources.options

/** Every status an event can have; `processing` is a Google conversion Google is still handling. */
export const EVENT_STATUSES = [
  "sent",
  "queued",
  "processing",
  "failed",
  "skipped",
] as const satisfies readonly ConversionStatus[]

/** The filters of the events list as the page URL holds them; every one is optional. */
export type EventFilters = {
  platform?: (typeof EVENT_PLATFORMS)[number]
  /** Destination keys; the list shows the events of all of them. */
  destinations?: string[]
  source?: (typeof EVENT_SOURCES)[number]
  kind?: FilterableEvent
  status?: (typeof EVENT_STATUSES)[number]
  range?: EventRangeDays
  q?: string
  /** Only the events one import made (the import detail links here). */
  importId?: string
  /** Only the events one Auto send rule made (the rule row links here). */
  ruleId?: string
}

/** The Events page, optionally pre-filtered or opened on one event (`?event=<id>`). */
export function conversionsEventsPath(
  workspaceId: string,
  options: Partial<EventFilters> & { event?: string } = {},
): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) {
      // The destinations travel as one comma-separated `destination`, like the Destinations page's.
      params.set(name === "destinations" ? "destination" : name, String(value))
    }
  }
  const query = params.toString()
  return `${conversionsBasePath(workspaceId)}/events${query ? `?${query}` : ""}`
}

import {
  type ConversionSearchScope,
  contactRepository,
  orderRepository,
} from "@chatbotx.io/database/repositories"
import { subDays, subMonths } from "date-fns"
import { workspaceService } from "../workspace/service"
import { decodeCursor, encodeCursor, hashFilters } from "./cursor"
import { resolveDestinations } from "./destination-ref"
import { ConversionsRequestError } from "./errors"
import { toConversionEventItems } from "./event-items"
import {
  type ConversionEventStore,
  compareItemsDescending,
  conversionEventSources,
  type EventReadScope,
  type PublicIdPrefix,
  parseConversionPublicId,
} from "./event-sources"
import { conversionEventOfMetaName } from "./history-row"
import {
  assertWithinRawHistory,
  localDateOf,
  localDayStart,
  shiftLocalDate,
} from "./local-days"
import {
  CONVERSION_SEARCH_MAX_CONTACTS,
  CONVERSION_SEARCH_MIN_LENGTH,
  CONVERSIONS_DEFAULT_RANGE_DAYS,
  CONVERSIONS_MAX_RANGE_MONTHS,
  type ConversionEventItem,
  type ConversionEventRecord,
  type ConversionEventsPage,
  conversionEventsCursorSchema,
  type ListConversionEventsInput,
  listConversionEventsInput,
} from "./schema"

// The Events list and the single-event read, over the four stores.

/**
 * A range that ends before it starts or spans more than 13 months is invalid;
 * one that starts before the raw history begins is `rangeTooOld`, so the caller
 * is told to move the start instead of silently getting a partial answer.
 */
function assertRange(since: Date, until: Date, now: Date): void {
  if (since.getTime() > until.getTime()) {
    throw new ConversionsRequestError("invalidRange")
  }
  assertWithinRawHistory(since, now)
  if (
    since.getTime() < subMonths(until, CONVERSIONS_MAX_RANGE_MONTHS).getTime()
  ) {
    throw new ConversionsRequestError("invalidRange")
  }
}

/**
 * The customers and orders a search term names. A term shorter than
 * `CONVERSION_SEARCH_MIN_LENGTH` is only valid as an order number (all digits);
 * one that names more customers than `CONVERSION_SEARCH_MAX_CONTACTS` is
 * refused rather than read partially. Customers come from the contacts list's
 * own keyword search (email and phone only when the caller may see them); an
 * in-store customer who never chatted has no contact, so only the order finds
 * their events.
 */
async function resolveSearch(
  input: { workspaceId: string; includeEmailAndPhone: boolean },
  term: string,
): Promise<ConversionSearchScope> {
  const isOrderNumber =
    NUMERIC_TERM.test(term) && term.length <= MAX_ORDER_NUMBER_DIGITS
  if (term.length < CONVERSION_SEARCH_MIN_LENGTH && !isOrderNumber) {
    throw new ConversionsRequestError("searchTooShort")
  }
  const [contactIds, orderId] = await Promise.all([
    term.length < CONVERSION_SEARCH_MIN_LENGTH
      ? []
      : contactRepository.findIdsByKeyword({
          workspaceId: input.workspaceId,
          keyword: term,
          includeEmailAndPhone: input.includeEmailAndPhone,
          limit: CONVERSION_SEARCH_MAX_CONTACTS + 1,
        }),
    isOrderNumber
      ? orderRepository.findIdByNumber({
          workspaceId: input.workspaceId,
          number: Number(term),
        })
      : null,
  ])
  if (contactIds.length > CONVERSION_SEARCH_MAX_CONTACTS) {
    throw new ConversionsRequestError("searchTooBroad")
  }
  return { contactIds, orderIds: orderId ? [orderId] : [] }
}

/**
 * The start of the last `days` workspace days ending with the day of `until`: the
 * local midnight `days - 1` days back, in the workspace time zone (Overview counts
 * the same days), never the browser's.
 */
async function workspaceRangeStart(
  workspaceId: string,
  days: number,
  until: Date,
): Promise<Date> {
  const workspace = await workspaceService.find({ where: { id: workspaceId } })
  const timezone = workspace?.timezone ?? "UTC"
  return localDayStart(
    shiftLocalDate(localDateOf(until, timezone), -(days - 1)),
    timezone,
  )
}

const NUMERIC_TERM = /^\d+$/
/** The event filter value that means every free-named event (not an internal one). */
const CUSTOM_EVENT = "custom"
/** An order number is a safe integer. */
const MAX_ORDER_NUMBER_DIGITS = 15

/**
 * One page of events of every platform, newest first. The four stores
 * (`history`, `inFlight`, `googleAds`, `tiktok`) share the order `(occurredAt, id)`
 * descending, so a page is the top `limit` of the union of each store's top
 * `limit + 1` after one shared position.
 *
 * Why one position rather than one per store: an event that ends between two
 * pages moves from `inFlight` to `history` under the SAME public id
 * (`mc_<id>` / `ac_<id>`), so every store compares against the same
 * `(occurredAt, id)`. Anything at or before the position was already
 * returned, whichever store held it; anything after it is still ahead
 * whichever store holds it now. A per-store position would let the moved
 * event reappear from `history`. Within a page the same id from both stores
 * (the terminal write committed between the two reads) is returned once,
 * preferring `history`; the in-flight read runs first, so an event is
 * never missed in the commit gap. Four store reads per page, plus one
 * lookup when a destination key names an inbox.
 */
export async function listConversionEvents(
  rawInput: ListConversionEventsInput,
): Promise<ConversionEventsPage> {
  const input = listConversionEventsInput.parse(rawInput)
  const cursor = input.cursor
    ? decodeCursor(input.cursor, conversionEventsCursorSchema)
    : null
  const until = input.to ?? (cursor ? new Date(cursor.u) : new Date())
  const since =
    input.from ??
    (cursor ? new Date(cursor.s) : undefined) ??
    (input.rangeDays
      ? await workspaceRangeStart(input.workspaceId, input.rangeDays, until)
      : subDays(until, CONVERSIONS_DEFAULT_RANGE_DAYS))
  assertRange(since, until, new Date())

  // "custom" is every free-named event, not the one literally named custom.
  const customEvent = input.event === CUSTOM_EVENT
  const event =
    input.event && !customEvent
      ? conversionEventOfMetaName(input.event)
      : undefined
  const destinationKeys = [
    ...new Set([
      ...(input.destinationKey ? [input.destinationKey] : []),
      ...(input.destinationKeys ?? []),
    ]),
  ].sort()
  const hash = await hashFilters([
    input.workspaceId,
    since.getTime(),
    until.getTime(),
    input.platform,
    destinationKeys.join(","),
    input.importId,
    input.ruleId,
    customEvent,
    event,
    input.source,
    input.status,
    input.search,
    input.includeEmailAndPhone,
  ])
  if (cursor && cursor.h !== hash) {
    throw new ConversionsRequestError("cursorFilterMismatch")
  }

  const search = input.search
    ? await resolveSearch(input, input.search)
    : undefined
  if (search && search.contactIds.length + search.orderIds.length === 0) {
    return { items: [], nextCursor: null }
  }

  const scope: EventReadScope = {
    workspaceId: input.workspaceId,
    search,
    since,
    until,
    platform: input.platform,
    destinations:
      destinationKeys.length > 0
        ? await resolveDestinations({
            workspaceId: input.workspaceId,
            destinationKeys,
          })
        : undefined,
    event,
    customEvent: customEvent ? (true as const) : undefined,
    source: input.source,
    status: input.status,
    importId: input.importId,
    ruleId: input.ruleId,
  }
  const page = {
    after: cursor
      ? { occurredAt: new Date(cursor.t), id: cursor.id }
      : undefined,
    limit: input.limit + 1,
  }

  const sources = conversionEventSources
  const [inFlight, googleAds, tiktok] = await Promise.all([
    sources.inFlight.listKeyset(scope, page),
    sources.googleAds.listKeyset(scope, page),
    sources.tiktok.listKeyset(scope, page),
  ])
  const history = await sources.history.listKeyset(scope, page)

  const byId = new Map<string, ConversionEventRecord>()
  for (const item of [...inFlight, ...googleAds, ...tiktok, ...history]) {
    // A retried event has a stale terminal row in history and a newer
    // generation in flight: the higher attempt wins, and a tie (the terminal
    // write committed between the two reads) keeps the history row.
    const seen = byId.get(item.id)
    if (!seen || item.attempts >= seen.attempts) {
      byId.set(item.id, item)
    }
  }
  const merged = [...byId.values()].sort(compareItemsDescending)
  const items = merged.slice(0, input.limit)
  const last = items.at(-1)

  return {
    items: await toConversionEventItems(input.workspaceId, items),
    nextCursor:
      merged.length > input.limit && last
        ? encodeCursor({
            v: 1,
            s: since.getTime(),
            u: until.getTime(),
            t: last.occurredAt.getTime(),
            id: last.id,
            h: hash,
          })
        : null,
  }
}

/**
 * The working row cannot say a send carried an Events Manager test code (only
 * history keeps it), so a terminal event's detail takes `isTest` from its history
 * row, as the list does. A newer generation in flight (a retry) is not that row.
 */
async function withHistoryTestFlag(
  input: { workspaceId: string; id: string },
  record: ConversionEventRecord,
): Promise<ConversionEventRecord> {
  if (record.isTest) {
    return record
  }
  const history = await conversionEventSources.history.findWorkspaceEvent(input)
  return history?.isTest && history.attempts >= record.attempts
    ? { ...record, isTest: true }
    : record
}

/** The stores that may hold an id of each prefix, freshest first. */
const storesOfPrefix: Record<PublicIdPrefix, ConversionEventStore[]> = {
  mc: ["inFlight", "history"],
  ac: ["inFlight", "history"],
  ga: ["googleAds"],
  tt: ["tiktok"],
}

/** The record and list item of one event by its public id; a Meta id names the working row first (it is the freshest), then history. */
export async function findConversionEvent(input: {
  workspaceId: string
  id: string
}): Promise<{ item: ConversionEventItem; record: ConversionEventRecord }> {
  const parsed = parseConversionPublicId(input.id)
  if (!parsed) {
    throw new ConversionsRequestError("invalidEventId")
  }
  const stores = storesOfPrefix[parsed.prefix]
  for (const store of stores) {
    const found = await conversionEventSources[store].findWorkspaceEvent(input)
    const record =
      found && store === "inFlight"
        ? await withHistoryTestFlag(input, found)
        : found
    if (record) {
      const [item] = await toConversionEventItems(input.workspaceId, [record])
      if (item) {
        return { item, record }
      }
    }
  }
  throw new ConversionsRequestError("eventNotFound")
}

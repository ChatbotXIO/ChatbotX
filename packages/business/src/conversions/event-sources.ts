import {
  type ConversionSource,
  type ConversionStatus,
  channelTypes,
  type GoogleAdsEventStatus,
  type googleAdsEventSourceValues,
  type TiktokConversionStatus,
} from "@chatbotx.io/database/partials"
import {
  adsConversionEventRepository,
  type ConversionEventValues,
  type ConversionInFlightIntegration,
  type ConversionSearchScope,
  conversionEventRepository,
  conversionStatRepository,
  googleAdsConversionEventRepository,
  metaCapiEventRepository,
  type TiktokConversionEventOrigin,
  tiktokEventsRepository,
} from "@chatbotx.io/database/repositories"
import {
  type AdsConversionEventType,
  adsConversionEventTypeValues,
} from "@chatbotx.io/database/schema"
import type {
  GoogleAdsConversionEventModel,
  TiktokConversionEventModel,
} from "@chatbotx.io/database/types"
import { isBigintId } from "@chatbotx.io/database/utils"
import { getGoogleAdsDayCounts } from "../google-ads/stats"
import { metaEventNamesOf } from "../meta-conversions/event-names"
import {
  googleAdsDestinationKey,
  tiktokDestinationKey,
} from "./destination-key"
import {
  adsConversionConversionSource,
  adsConversionConversionStatus,
  adsConversionDestination,
  conversionEventOfMetaName,
  metaCapiConversionSource,
  metaEventNamesOfConversionEvent,
  toAdsConversionHistoryRow,
  toMetaCapiHistoryRow,
} from "./history-row"
import { localDayEnd, localDayStart } from "./local-days"
import type { ConversionEventRecord } from "./schema"
import { readStatWindow } from "./stat-window"

/** The four places a conversion event is read from. */
export type ConversionEventStore =
  | "history"
  | "inFlight"
  | "googleAds"
  | "tiktok"

/** A destination filter resolved once per request, so no store re-parses the key. */
export type ResolvedDestination =
  | {
      kind: "meta"
      destinationKey: string
      /** Null when the integration is gone: only history can still hold its events. */
      integration: ConversionInFlightIntegration | null
    }
  | {
      kind: "googleAds"
      destinationKey: string
      /** Null for the events of a disconnected account. */
      integrationGoogleAdsId: string | null
    }

export type EventReadScope = {
  workspaceId: string
  since: Date
  until: Date
  platform?: ConversionEventRecord["platform"]
  /** Only these destinations; omitted = every destination. */
  destinations?: ResolvedDestination[]
  /** Already normalized (`purchase`, not `Purchase`). */
  event?: string
  /** Only the free-named events: every event that is not one of the internal ones. */
  customEvent?: true
  source?: ConversionSource
  status?: ConversionStatus
  /** A resolved free-text search: only events of these customers or orders. */
  search?: ConversionSearchScope
  /** Only the events this import made. */
  importId?: string
  /** Only the events this Auto send rule made. */
  ruleId?: string
}

type EventKeysetPage = {
  /** The last item of the previous page. */
  after?: { occurredAt: Date; id: string }
  limit: number
}

/** A range of workspace-local days; `todayLocal` splits what the rollup has covered from what it has not. */
export type EventAggregateScope = Pick<
  EventReadScope,
  "workspaceId" | "platform" | "event" | "source"
> & {
  /** Only these destinations; unset reads all of them. */
  destinations?: ResolvedDestination[]
  from: string
  to: string
  timezone: string
  todayLocal: string
}

/**
 * One counted combination. A store that does not break a dimension down leaves
 * it `null` (Google reports counts per day and status only), and `localDate` is
 * `null` for a store that is not bucketed by day (in-flight rows).
 */
export type ConversionAggregateRow = {
  localDate: string | null
  event: string | null
  source: ConversionSource | null
  status: ConversionStatus
  currency: string
  count: number
  valueSum: string
}

export type ConversionEventSource = {
  /** The page of items after `page.after` that match the scope, newest first. */
  listKeyset: (
    scope: EventReadScope,
    page: EventKeysetPage,
  ) => Promise<ConversionEventRecord[]>
  /** The event a public id names in the workspace, or null (also for another store's id). */
  findWorkspaceEvent: (input: {
    workspaceId: string
    id: string
  }) => Promise<ConversionEventRecord | null>
  aggregate: (scope: EventAggregateScope) => Promise<ConversionAggregateRow[]>
}

const publicIdPattern = /^(mc|ac|ga|tt)_(\d+)$/

const publicIdPrefixes = ["mc", "ac", "ga", "tt"] as const
/** The store a public id belongs to: Meta CAPI, Auto send, Google Ads or TikTok. */
export type PublicIdPrefix = (typeof publicIdPrefixes)[number]

const isPublicIdPrefix = (value: string | undefined): value is PublicIdPrefix =>
  (publicIdPrefixes as readonly (string | undefined)[]).includes(value)

/** Splits a public id into its store prefix and the origin row id. */
export function parseConversionPublicId(
  id: string,
): { prefix: PublicIdPrefix; rawId: string } | null {
  const match = publicIdPattern.exec(id)
  const prefix = match?.[1]
  const rawId = match?.[2]
  // An id past the bigint range names no row and would fail in the database.
  return rawId && isBigintId(rawId) && isPublicIdPrefix(prefix)
    ? { prefix, rawId }
    : null
}

/** Newest first; ties by id in code-unit order, the same order the SQL `C` collation gives. */
export const compareItemsDescending = (
  a: Pick<ConversionEventRecord, "occurredAt" | "id">,
  b: Pick<ConversionEventRecord, "occurredAt" | "id">,
): number => {
  const byTime = b.occurredAt.getTime() - a.occurredAt.getTime()
  if (byTime !== 0) {
    return byTime
  }
  if (a.id === b.id) {
    return 0
  }
  return a.id < b.id ? 1 : -1
}

const toItem = (row: ConversionEventValues): ConversionEventRecord => ({
  id: row.id,
  platform: row.platform,
  destinationKey: row.destinationKey,
  channel: channelTypes.parse(row.channel),
  event: row.event,
  providerEventName: row.providerEventName,
  source: row.source,
  rawSource: row.rawSource,
  status: row.status,
  statusReason: row.statusReason ?? null,
  value: row.value ?? null,
  currency: row.currency ?? null,
  contactId: row.contactId ?? null,
  contactInboxId: row.contactInboxId ?? null,
  matchedAs: row.matchedAs ?? null,
  orderId: row.orderId ?? null,
  externalOrderId: row.externalOrderId ?? null,
  importId: row.importId ?? null,
  importRow: row.importRow ?? null,
  ruleId: row.ruleId ?? null,
  flowId: row.flowId ?? null,
  createdById: row.createdById ?? null,
  resendOfId: row.resendOfId ?? null,
  isTest: row.isTest ?? false,
  attempts: row.attempts ?? 0,
  adId: row.adId ?? null,
  occurredAt: row.occurredAt,
  receivedAt: row.recordedAt,
  createdAt: row.originCreatedAt ?? row.recordedAt,
  sentAt: row.sentAt ?? null,
  errorCode: row.errorCode ?? null,
  products: row.products ?? null,
})

const inverseOf = <TRaw extends string, TNormalized extends string>(
  map: Record<TRaw, TNormalized>,
  wanted: TNormalized | undefined,
): TRaw[] | undefined =>
  wanted === undefined
    ? undefined
    : (Object.keys(map) as TRaw[]).filter((raw) => map[raw] === wanted)

/** The destinations a scope names (`scope.destinations`): one for a page read, several for an aggregate; undefined means all. */
const metaDestinations = (scope: EventReadScope | EventAggregateScope) =>
  scope.destinations?.filter((destination) => destination.kind === "meta")

/** Every store keeps a row only for one platform; `undefined` filters match all. */
const isMetaScope = (scope: EventReadScope | EventAggregateScope): boolean =>
  (scope.platform === undefined || scope.platform === "meta") &&
  (metaDestinations(scope)?.length ?? 1) > 0

// ---------------------------------------------------------------- history

const historySource: ConversionEventSource = {
  async listKeyset(scope, page) {
    if (!isMetaScope(scope)) {
      return []
    }
    const rows = await conversionEventRepository.listKeyset({
      workspaceId: scope.workspaceId,
      since: scope.since,
      until: scope.until,
      after: page.after,
      limit: page.limit,
      destinationKeys: metaDestinations(scope)?.map(
        ({ destinationKey }) => destinationKey,
      ),
      status: scope.status,
      source: scope.source,
      event: scope.event,
      eventNotIn: scope.customEvent
        ? [...adsConversionEventTypeValues]
        : undefined,
      search: scope.search,
      importId: scope.importId,
      ruleId: scope.ruleId,
    })
    return rows.map(toItem)
  },

  async findWorkspaceEvent({ workspaceId, id }) {
    const parsed = parseConversionPublicId(id)
    if (!(parsed?.prefix === "mc" || parsed?.prefix === "ac")) {
      return null
    }
    const row = await conversionEventRepository.findByOrigin({
      workspaceId,
      originStore: parsed.prefix === "mc" ? "metaCapi" : "adsConversion",
      originId: parsed.rawId,
    })
    return row ? toItem(row) : null
  },

  /** Days before today from the daily totals, today from the raw rows (`readStatWindow`). */
  async aggregate(scope) {
    if (!isMetaScope(scope)) {
      return []
    }
    const destinationKeys = metaDestinations(scope)?.map(
      ({ destinationKey }) => destinationKey,
    )
    const filters = {
      workspaceId: scope.workspaceId,
      destinationKeys,
      // `isMetaScope` let only Meta (or every platform) through.
      platform: scope.platform === "meta" ? ("meta" as const) : undefined,
      event: scope.event,
      source: scope.source,
    }

    return await readStatWindow(scope, {
      days: ({ since, until }) =>
        conversionStatRepository.aggregateRange({ ...filters, since, until }),
      today: async (range) =>
        (
          await conversionEventRepository.aggregateLive({
            ...filters,
            ...range,
          })
        ).map((row) => ({ ...row, localDate: scope.todayLocal })),
    })
  },
}

// --------------------------------------------------------------- in flight

/** The integrations a scope narrows the in-flight stores to; undefined reads every integration. */
const inFlightIntegrations = (scope: EventReadScope | EventAggregateScope) =>
  metaDestinations(scope)?.flatMap((destination) =>
    destination.kind === "meta" && destination.integration
      ? [destination.integration]
      : [],
  )

const metaInFlightFilter = (scope: EventReadScope | EventAggregateScope) => ({
  integrations: inFlightIntegrations(scope),
  rawSources: inverseOf(metaCapiConversionSource, scope.source),
  eventNames: scope.event
    ? metaEventNamesOfConversionEvent(scope.event)
    : undefined,
  eventNamesNotIn:
    "customEvent" in scope && scope.customEvent
      ? adsConversionEventTypeValues.flatMap(metaEventNamesOf)
      : undefined,
  importId: "importId" in scope ? scope.importId : undefined,
})

const adsEventTypes = (
  event: string | undefined,
): AdsConversionEventType[] | undefined =>
  event === undefined
    ? undefined
    : adsConversionEventTypeValues.filter((type) => type === event)

const adsInFlightFilter = (scope: EventReadScope | EventAggregateScope) => ({
  integrations: inFlightIntegrations(scope),
  rawSources: inverseOf(adsConversionConversionSource, scope.source),
  eventTypes: adsEventTypes(scope.event),
  ruleId: "ruleId" in scope ? scope.ruleId : undefined,
})

/** In flight means queued: a request for any other status, platform or a gone integration reads nothing. */
const inFlightApplies = (
  scope: EventReadScope | EventAggregateScope,
): boolean =>
  isMetaScope(scope) &&
  !(
    "status" in scope &&
    scope.status !== undefined &&
    scope.status !== "queued"
  ) &&
  // Destinations whose integration is gone leave nothing in flight to read.
  inFlightIntegrations(scope)?.length !== 0

const inFlightSource: ConversionEventSource = {
  async listKeyset(scope, page) {
    if (!inFlightApplies(scope)) {
      return []
    }
    const base = {
      workspaceId: scope.workspaceId,
      since: scope.since,
      until: scope.until,
      after: page.after,
      limit: page.limit,
      search: scope.search,
    }
    const metaFilter = metaInFlightFilter(scope)
    const adsFilter = adsInFlightFilter(scope)
    const [metaRows, adsRows] = await Promise.all([
      // An Auto send rule makes no Meta CAPI row, and an import makes no Auto send row.
      metaFilter.rawSources?.length === 0 || scope.ruleId
        ? []
        : conversionEventRepository.listInFlightMetaCapi({
            ...base,
            ...metaFilter,
          }),
      adsFilter.rawSources?.length === 0 ||
      adsFilter.eventTypes?.length === 0 ||
      scope.customEvent ||
      scope.importId
        ? []
        : conversionEventRepository.listInFlightAdsConversion({
            ...base,
            ...adsFilter,
          }),
    ])

    return [
      ...metaRows.map(({ event, ...links }) =>
        toItem(toMetaCapiHistoryRow(event, links, event.createdAt)),
      ),
      ...adsRows.map(({ event, ...links }) =>
        toItem(toAdsConversionHistoryRow(event, links, event.createdAt)),
      ),
    ]
      .sort(compareItemsDescending)
      .slice(0, page.limit)
  },

  /** The working row, whatever its status: it outlives the terminal write until the prune. */
  async findWorkspaceEvent({ workspaceId, id }) {
    const parsed = parseConversionPublicId(id)
    if (!(parsed?.prefix === "mc" || parsed?.prefix === "ac")) {
      return null
    }
    if (parsed.prefix === "mc") {
      const event = await metaCapiEventRepository.findWorkspaceEvent({
        id: parsed.rawId,
        workspaceId,
      })
      if (!event) {
        return null
      }
      const links = await conversionEventRepository.resolveLinks({
        workspaceId,
        channel: event.channel,
        integrationId: event.integrationId,
        contactInboxId: event.contactInboxId,
      })
      return toItem(toMetaCapiHistoryRow(event, links, event.createdAt))
    }
    const event = await adsConversionEventRepository.findWorkspaceEvent({
      id: parsed.rawId,
      workspaceId,
    })
    if (!event) {
      return null
    }
    const destination = adsConversionDestination(event)
    const links = await conversionEventRepository.resolveLinks({
      workspaceId,
      channel: destination.channel,
      integrationId: destination.integrationId,
      contactInboxId: event.contactInboxId,
    })
    return toItem(toAdsConversionHistoryRow(event, links, event.createdAt))
  },

  async aggregate(scope) {
    if (!inFlightApplies(scope)) {
      return []
    }
    const window = {
      workspaceId: scope.workspaceId,
      since: localDayStart(scope.from, scope.timezone),
      until: localDayEnd(scope.to, scope.timezone),
    }
    const metaFilter = metaInFlightFilter(scope)
    const adsFilter = adsInFlightFilter(scope)
    const [metaRows, adsRows] = await Promise.all([
      metaFilter.rawSources?.length === 0
        ? []
        : conversionEventRepository.aggregateInFlightMetaCapi({
            ...window,
            ...metaFilter,
          }),
      adsFilter.rawSources?.length === 0 || adsFilter.eventTypes?.length === 0
        ? []
        : conversionEventRepository.aggregateInFlightAdsConversion({
            ...window,
            ...adsFilter,
          }),
    ])

    return [
      ...metaRows.map((row) => ({
        ...row,
        localDate: null,
        event: conversionEventOfMetaName(row.event),
        source: metaCapiConversionSource[row.source],
        status: "queued" as const,
      })),
      ...adsRows.map((row) => ({
        ...row,
        localDate: null,
        source: adsConversionConversionSource[row.source],
        status: adsConversionConversionStatus.pending,
      })),
    ]
  },
}

// ------------------------------------------------------------- Google Ads

/** Google's own status wording, normalized: `processed` is the confirmed one, `sent` is still being processed. */
export const googleAdsConversionStatus = {
  pending: "queued",
  sending: "queued",
  sent: "processing",
  processed: "sent",
  failed: "failed",
  skipped_no_account: "skipped",
  skipped_expired: "skipped",
} as const satisfies Record<GoogleAdsEventStatus, ConversionStatus>

const googleAdsConversionSource = {
  flowStep: "flow",
  triggerAction: "trigger",
  // An Inbox order a member confirmed and marked paid; the Meta send of the
  // same order is recorded as `manual` too.
  order: "manual",
  // A lead status change, sent by the platform without a rule or a flow.
  lead: "platformAutomatic",
} as const satisfies Record<
  (typeof googleAdsEventSourceValues)[number],
  ConversionSource
>

const GOOGLE_ID_PREFIX = "ga_"

const toGoogleItem = (
  row: GoogleAdsConversionEventModel,
): ConversionEventRecord => {
  const status = googleAdsConversionStatus[row.status]
  return {
    id: `${GOOGLE_ID_PREFIX}${row.id}`,
    platform: "google",
    destinationKey: googleAdsDestinationKey(row.integrationGoogleAdsId),
    channel: row.channel,
    event: row.conversionActionName ?? row.conversionActionId,
    // The action's own name; the numeric id only when it has none.
    providerEventName: row.conversionActionName ?? row.conversionActionId,
    source: googleAdsConversionSource[row.source],
    rawSource: row.source,
    status,
    statusReason: status === "skipped" ? row.status : null,
    value: row.value,
    currency: row.currency,
    contactId: null,
    contactInboxId: row.contactInboxId,
    matchedAs: row.contactInboxId ? "chat" : null,
    orderId: null,
    externalOrderId: null,
    importId: null,
    importRow: null,
    ruleId: null,
    flowId: null,
    createdById: null,
    resendOfId: null,
    isTest: false,
    attempts: row.attempt,
    adId: null,
    occurredAt: row.occurredAt,
    receivedAt: row.createdAt,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    errorCode: row.failureStage,
    products: null,
  }
}

/** The Google accounts a scope names: their ids (`null` for the disconnected one), `undefined` for every account. */
const googleAdsIds = (
  scope: EventReadScope | EventAggregateScope,
): (string | null)[] | undefined =>
  scope.destinations?.flatMap((destination) =>
    destination.kind === "googleAds"
      ? [destination.integrationGoogleAdsId]
      : [],
  )

const googleApplies = (scope: EventReadScope | EventAggregateScope): boolean =>
  (scope.platform === undefined || scope.platform === "google") &&
  // A Google conversion has no import file and no Auto send rule.
  !("importId" in scope && (scope.importId || scope.ruleId)) &&
  (googleAdsIds(scope)?.length ?? 1) > 0

const googleStatuses = (
  status: ConversionStatus | undefined,
): GoogleAdsEventStatus[] | undefined =>
  inverseOf(googleAdsConversionStatus, status)

const googleAdsSource: ConversionEventSource = {
  async listKeyset(scope, page) {
    // Google events carry no normalized event name to filter by.
    if (
      !googleApplies(scope) ||
      scope.event !== undefined ||
      scope.customEvent
    ) {
      return []
    }
    const statuses = googleStatuses(scope.status)
    const sources = inverseOf(googleAdsConversionSource, scope.source)
    if (statuses?.length === 0 || sources?.length === 0) {
      return []
    }
    const rows = await googleAdsConversionEventRepository.listKeyset({
      workspaceId: scope.workspaceId,
      since: scope.since,
      until: scope.until,
      after: page.after,
      limit: page.limit,
      statuses,
      sources,
      integrationGoogleAdsIds: googleAdsIds(scope),
      contactIds: scope.search?.contactIds,
    })
    return rows.map(toGoogleItem)
  },

  async findWorkspaceEvent({ workspaceId, id }) {
    const parsed = parseConversionPublicId(id)
    if (parsed?.prefix !== "ga") {
      return null
    }
    const row = await googleAdsConversionEventRepository.findWorkspaceEvent({
      id: parsed.rawId,
      workspaceId,
    })
    return row ? toGoogleItem(row) : null
  },

  /** Google's per-day status counts of the named accounts (every account when none is named): no event, source or value breakdown. */
  async aggregate(scope) {
    if (
      !googleApplies(scope) ||
      scope.event !== undefined ||
      scope.source !== undefined
    ) {
      return []
    }
    const timeseries = await getGoogleAdsDayCounts({
      workspaceId: scope.workspaceId,
      from: scope.from,
      to: scope.to,
      tz: scope.timezone,
      integrationGoogleAdsIds: googleAdsIds(scope),
    })
    return timeseries.flatMap((point) =>
      (Object.entries(point.counts) as [GoogleAdsEventStatus, number][]).map(
        ([rawStatus, count]) => ({
          localDate: point.date,
          event: null,
          source: null,
          status: googleAdsConversionStatus[rawStatus],
          currency: "",
          count,
          valueSum: "0",
        }),
      ),
    )
  },
}

// ----------------------------------------------------------------- TikTok

/** TikTok's own status wording, normalized. */
export const tiktokConversionStatus = {
  pending: "queued",
  sent: "sent",
  failed: "failed",
  skipped: "skipped",
} as const satisfies Record<TiktokConversionStatus, ConversionStatus>

/** Where a TikTok event came from: a sold order (reported the way an Inbox order's Google conversion is) or a flow step. */
const tiktokConversionSource = {
  order: "manual",
  flowStep: "flow",
} as const satisfies Record<TiktokConversionEventOrigin, ConversionSource>

const TIKTOK_ID_PREFIX = "tt_"
const TIKTOK_ORDER_EVENT_ID_PREFIX = "order-purchase-"

const tiktokOriginOf = (
  row: Pick<TiktokConversionEventModel, "eventId">,
): TiktokConversionEventOrigin =>
  row.eventId.startsWith(TIKTOK_ORDER_EVENT_ID_PREFIX) ? "order" : "flowStep"

/**
 * A TikTok event as a list item. TikTok keeps no channel or click of its own:
 * the event matches the buyer by hashed phone, email or contact id, so the
 * channel is `tiktok` (the platform) and the customer is the event's contact.
 * It happened when it was recorded (`createdAt`, the time sent to TikTok).
 */
const toTiktokItem = (
  row: TiktokConversionEventModel,
): ConversionEventRecord => {
  const status = tiktokConversionStatus[row.status]
  const origin = tiktokOriginOf(row)
  return {
    id: `${TIKTOK_ID_PREFIX}${row.id}`,
    platform: "tiktok",
    destinationKey: tiktokDestinationKey(row.pixelCode),
    channel: "tiktok",
    event: row.eventName,
    providerEventName: row.eventName,
    source: tiktokConversionSource[origin],
    rawSource: origin,
    status,
    // A TikTok event is skipped only when its pixel is no longer connected
    // (connection gone, or switched to another pixel), which a missing reason
    // already reads as (`notConnected`).
    statusReason: null,
    value: row.value === null ? null : String(row.value),
    currency: row.currency,
    contactId: row.contactId,
    contactInboxId: null,
    matchedAs: null,
    orderId: row.orderId,
    externalOrderId: null,
    importId: null,
    importRow: null,
    ruleId: null,
    flowId: null,
    createdById: null,
    resendOfId: null,
    isTest: false,
    attempts: row.attempts,
    adId: null,
    occurredAt: row.createdAt,
    receivedAt: row.createdAt,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    errorCode: status === "failed" ? row.error : null,
    products: null,
  }
}

/**
 * TikTok events have no destination of the Destinations list, no normalized
 * event, no import and no Auto send rule: any of those filters reads nothing.
 */
const tiktokApplies = (scope: EventReadScope | EventAggregateScope): boolean =>
  (scope.platform === undefined || scope.platform === "tiktok") &&
  scope.destinations === undefined &&
  scope.event === undefined &&
  !("customEvent" in scope && scope.customEvent) &&
  !("importId" in scope && (scope.importId || scope.ruleId))

const tiktokFilters = (scope: EventReadScope | EventAggregateScope) => ({
  statuses: inverseOf(
    tiktokConversionStatus,
    "status" in scope ? scope.status : undefined,
  ),
  origins: inverseOf(tiktokConversionSource, scope.source),
})

const tiktokSource: ConversionEventSource = {
  async listKeyset(scope, page) {
    const { statuses, origins } = tiktokFilters(scope)
    if (
      !tiktokApplies(scope) ||
      statuses?.length === 0 ||
      origins?.length === 0
    ) {
      return []
    }
    const rows = await tiktokEventsRepository.listKeyset({
      workspaceId: scope.workspaceId,
      since: scope.since,
      until: scope.until,
      after: page.after,
      limit: page.limit,
      statuses,
      origins,
      search: scope.search,
    })
    return rows.map(toTiktokItem)
  },

  async findWorkspaceEvent({ workspaceId, id }) {
    const parsed = parseConversionPublicId(id)
    if (parsed?.prefix !== "tt") {
      return null
    }
    const row = await tiktokEventsRepository.findEvent({
      id: parsed.rawId,
      workspaceId,
    })
    return row ? toTiktokItem(row) : null
  },

  /** Per-day status counts: no event or value breakdown, like Google's. */
  async aggregate(scope) {
    const { origins } = tiktokFilters(scope)
    if (!tiktokApplies(scope) || origins?.length === 0) {
      return []
    }
    const rows = await tiktokEventsRepository.countByDayAndStatus({
      workspaceId: scope.workspaceId,
      since: localDayStart(scope.from, scope.timezone),
      until: localDayEnd(scope.to, scope.timezone),
      timezone: scope.timezone,
      origins,
    })
    return rows.map((row) => ({
      localDate: row.date,
      event: null,
      source: null,
      status: tiktokConversionStatus[row.status],
      currency: "",
      count: row.count,
      valueSum: "0",
    }))
  },
}

/** One reader per store; the merge, the cursor and the overview only ever talk to this map. */
export const conversionEventSources = {
  history: historySource,
  inFlight: inFlightSource,
  googleAds: googleAdsSource,
  tiktok: tiktokSource,
} as const satisfies Record<ConversionEventStore, ConversionEventSource>

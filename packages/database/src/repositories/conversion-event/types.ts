import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import type {
  ConversionSource,
  ConversionStatus,
} from "../../partials/conversion-event"
import type { conversionEventModel } from "../../schema"
import type {
  AdsConversionEventModel,
  AdsConversionRuleModel,
  ConversionEventModel,
  MetaCapiEventModel,
} from "../../types"
import type { KeysetCursor } from "../keyset"

export type ConversionEventValues = typeof conversionEventModel.$inferInsert

/** Names by id (destinations by `{channel}:{inboxId}`); a missing or deleted row is absent. */
export type ConversionEventLabels = {
  destinations: Record<string, string | null>
  contacts: Record<string, string | null>
  /** A contact inbox's contact and its name, for events that only know the inbox (Google Ads). */
  contactInboxes: Record<string, { contactId: string; name: string | null }>
  /** The Auto send rules an event came from: what they report and what fires them. */
  rules: Record<
    string,
    {
      eventType: AdsConversionRuleModel["eventType"]
      trigger: AdsConversionRuleModel["trigger"]
    }
  >
  flows: Record<string, string | null>
  imports: Record<string, string | null>
  users: Record<string, string | null>
}

/** What a free-text search resolved to: the history is then read by these ids only. */
export type ConversionSearchScope = {
  contactIds: string[]
  orderIds: string[]
}

export type ConversionEventListInput = {
  workspaceId: string
  /** Inclusive lower bound of `occurredAt`. */
  since: Date
  /** Inclusive upper bound of `occurredAt`. */
  until: Date
  /** Last item of the previous page; the page starts after it. */
  after?: KeysetCursor
  limit: number
  /** Only these destinations: omitted = every destination, an empty list = none. */
  destinationKeys?: string[]
  status?: ConversionStatus
  source?: ConversionSource
  event?: string
  /** Only events whose name is none of these (the free-named, "custom" ones). */
  eventNotIn?: string[]
  search?: ConversionSearchScope
  /** Only events an import file made. */
  importId?: string
  /** Only events an Auto send rule made. */
  ruleId?: string
}

export type ConversionLiveAggregateInput = {
  workspaceId: string
  since: Date
  until: Date
  /** Only these destinations: omitted = every destination, an empty list = none. */
  destinationKeys?: string[]
  platform?: ConversionEventModel["platform"]
  event?: string
  source?: ConversionSource
}

export type ConversionLiveAggregateRow = {
  event: string
  source: ConversionSource
  status: ConversionStatus
  currency: string
  count: number
  valueSum: string
}

/** A destination of the working tables: its channel and that channel's integration id. */
export type ConversionInFlightIntegration = {
  channel: MetaCapiChannel
  integrationId: string
}

type InFlightScope = {
  workspaceId: string
  since: Date
  until: Date
  /** Only events of these contacts or orders. */
  search?: ConversionSearchScope
  /** Only these destinations; omitted = every destination. */
  integrations?: ConversionInFlightIntegration[]
}

export type ConversionInFlightMetaCapiInput = InFlightScope & {
  /** Raw `MetaCapiEvent.source` values; omitted = every source. */
  rawSources?: MetaCapiEventModel["source"][]
  /** Raw Meta event names; omitted = every event. */
  eventNames?: string[]
  /** Raw Meta event names to leave out (the free-named, "custom" events). */
  eventNamesNotIn?: string[]
  /** Only events this import made (`MetaCapiEvent_importId_idx`). */
  importId?: string
}

export type ConversionInFlightAdsConversionInput = InFlightScope & {
  rawSources?: AdsConversionEventModel["source"][]
  eventTypes?: AdsConversionEventModel["eventType"][]
  /** Only events this Auto send rule made (read back from `sourceEventId`). */
  ruleId?: string
}

export type ConversionInFlightListInput<TFilter> = TFilter & {
  /** Last item of the previous page, by its public id. */
  after?: KeysetCursor
  limit: number
}

export type ConversionInFlightAggregateRow<TEvent, TSource> = {
  event: TEvent
  source: TSource
  currency: string
  count: number
  valueSum: string
}

/** What the daily totals cannot say about Auto send rules (`statusReason` is the raw skipped status). */
export type ConversionRuleDetails = {
  skipReasons: {
    ruleId: string
    statusReason: string | null
    count: number
  }[]
  lastSent: { ruleId: string; sentAt: Date }[]
}

export type ConversionFunnelRangeInput = {
  workspaceId: string
  since: Date
  until: Date
  /** `meta:{channel}:{inboxId}` keys of the accounts being reported: omitted = all, an empty list = none. */
  destinationKeys?: string[]
  /** Only events of this channel; omitted = every channel. */
  channel?: string
  /** Viewer IANA time zone for the day-bucketed read. */
  timezone?: string
}

/** Auto send events per delivery outcome: `statusReason` is the raw `capiStatus` of a skipped event. */
export type ConversionAdsStatusCount = {
  status: ConversionStatus
  statusReason: string | null
  count: number
}

export type ConversionAdsExportInput = Omit<
  ConversionFunnelRangeInput,
  "timezone"
> & {
  /** The leads (`lead`) or purchases (`purchase`) segment. */
  event: "lead" | "purchase"
  adId?: string | null
  /** Last row of the previous page; the page starts after it. */
  after?: KeysetCursor
  limit: number
  /** Also select each row's channel. */
  withChannel?: boolean
}

export type ConversionAdsExportRow = {
  /** The `AdsConversionEvent` id the row came from. */
  id: string
  contactId: string
  contactName: string | null
  phoneNumber: string | null
  email: string | null
  adId: string | null
  occurredAt: Date
  channel?: string
}

export type ConversionFunnelCountByAd = {
  adId: string | null
  event: string
  channel: string
  count: number
  /** Sum of the value of `purchase` events only. */
  purchaseValue: string | null
}

export type ConversionFunnelCountByDayAndAd = {
  date: string
  adId: string | null
  event: string
  channel: string
  count: number
}

/** The working-table row plus what a history row needs from other tables. */
export type ConversionBackfillSource<TEvent> = {
  event: TEvent
  inboxId: string | null
  contactId: string | null
}

export type ConversionBackfillBatchInput = {
  /** Primary key of the last row already copied (ids are time-ordered). */
  afterId: string | null
  limit: number
  /** Rows that occurred before this are past the raw retention and skipped. */
  occurredSince: Date
}

/**
 * Where the previous final-pass page ended: the row's `updatedAt` as text (the column keeps
 * microseconds, a JS `Date` only milliseconds, so the last row of a page would match its own
 * cursor) and its id.
 */
export type ConversionBackfillFinalPassCursor = {
  updatedAt: string
  id: string
}

export type ConversionBackfillFinalPassPage<TEvent> = {
  sources: ConversionBackfillSource<TEvent>[]
  /** Pass it as `after` for the next page; null when this page is empty. */
  next: ConversionBackfillFinalPassCursor | null
}

export type ConversionBackfillFinalPassInput = {
  /** Terminal rows that ended at or after this (the backfill start). */
  updatedSince: Date
  /** Continue after this row; null starts at `updatedSince`. */
  after: ConversionBackfillFinalPassCursor | null
  /** Rows that occurred before this are past the raw retention and never copied. */
  occurredSince: Date
  limit: number
}

export type ConversionHistoryLinksInput = {
  workspaceId: string
  channel: MetaCapiChannel
  integrationId: string
  contactInboxId: string | null
}

export type ConversionHistoryLinks = {
  /** NULL when the integration no longer exists. */
  inboxId: string | null
  /** NULL for an offline event or a deleted contact inbox. */
  contactId: string | null
}

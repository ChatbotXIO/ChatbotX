import {
  type AdReferralChannelType,
  channelTypes,
  DEFAULT_ADS_CONVERSION_CHANNEL,
} from "@chatbotx.io/utils/channel"
import type { IndexColumn } from "drizzle-orm/pg-core"
import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  type SQL,
  sql,
} from "../../client"
import type { ConversionSource } from "../../partials/conversion-event"
import {
  adConversationPredicate,
  anyChannelAdConversationPredicate,
} from "../../queries/ad-referral"
import { buildCtwaSegmentPredicate } from "../../queries/contact-filter/ctwa-retarget"
import { zonedDateKey } from "../../queries/date-bucket"
import type {
  AdsConversionCapiStatus,
  AdsConversionChannel,
  AdsConversionEventType,
} from "../../schema"
import {
  adsConversionEventModel,
  contactInboxModel,
  contactModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
} from "../../schema"
import type { AdsConversionEventModel, ContactInboxModel } from "../../types"
import { contactConversionRepository } from "../contact-conversion"
import type { AdEligibleInboxChannel } from "../contact-inbox/repository"
import {
  conversionOrderOccurrenceRepository,
  type OrderOccurrenceHolder,
} from "../conversion-order-occurrence"
import { afterKeyset, publicIdC } from "../keyset"
import {
  claimable,
  leaseHeldBy,
  leaseValues,
  pruneTerminalWithHistory,
  staleLease,
} from "../send-lease"

export type AdsConversionEventCreateValues = Omit<
  typeof adsConversionEventModel.$inferInsert,
  "id"
>

export type AdsConversionEventAttribution = Pick<
  ContactInboxModel,
  "id" | "referral"
> & {
  wabaId: string
}

/** A chat an ad reached, with the integration of the WhatsApp inbox it belongs to. */
export type WhatsappInboxAttribution = AdsConversionEventAttribution & {
  integrationId: string
}

/**
 * Messenger/Instagram attribution shape returned by
 * `findAttributionsByAdReferral` — unlike WhatsApp there is no per-channel
 * `wabaId`-equivalent identity column, so this is just the attributed
 * contact inbox row and its integration.
 */
export type AdReferralInboxAttribution = Pick<
  ContactInboxModel,
  "id" | "referral"
> & { integrationId: string }

export type FindWorkspaceEventInput = {
  id: string
  workspaceId: string
}

export type ClaimStalePendingInput = {
  /** Pending rows last touched before this are stale. */
  staleBefore: Date
  /** Rows whose event time is before this are past what Meta accepts and are left to `listExpiredPending`. */
  occurredAfter: Date
  limit: number
}

/** The statuses of an event that has not ended: waiting for a send, or being sent. */
const inFlightStatuses = [
  "pending",
  "sending",
] as const satisfies readonly AdsConversionCapiStatus[]

/** Statuses a claimed (`sending`) event can be finished into. */
export type AdsFinishStatus = Exclude<
  AdsConversionCapiStatus,
  "pending" | "sending"
>

export type AdsLeaseRef = FindWorkspaceEventInput & { claimToken: string }

/**
 * Ends an event: a `sending` one under its lease (`claimToken` is required and
 * fences the write), or a `pending` one that never got a lease (the expiry sweep).
 */
export type UpdateCapiStatusInput = FindWorkspaceEventInput & {
  to: AdsFinishStatus
  capiSentAt?: Date
  /** Why a `failed` event did not go out: a reserved sweep marker, never raw provider text. */
  capiError?: string
} & ({ from: "pending" } | { from: "sending"; claimToken: string })

export type CtwaConversationCountByAd = {
  adId: string | null
  conversations: number
}

export type CtwaConversationCountByDayAndAd = {
  date: string
  adId: string | null
  conversations: number
}

export type AdConversationCountByAd = {
  adId: string | null
  conversations: number
}

export type AdConversationCountByDayAndAd = {
  date: string
  adId: string | null
  conversations: number
}

/**
 * "All channels" (Ads Analytics default) conversation counts — grouped by
 * `(adId, channel)` unlike every other conversation-count method here (which
 * are one-channel-at-a-time). Per-ad IDENTITY still stays `adId` upstream:
 * the business layer folds these `(adId, channel)` groups into its existing
 * `adId`-keyed funnel map, collecting each ad's distinct channel set as a
 * passenger label rather than splitting the row.
 */
export type AllChannelConversationCountByAd = {
  adId: string | null
  channel: string
  conversations: number
}

export type AllChannelConversationCountByDayAndAd = {
  date: string
  adId: string | null
  channel: string
  conversations: number
}

export type AdsConversionEventCountByAd = {
  adId: string | null
  eventType: AdsConversionEventType
  count: number
  purchaseValue: string | null
  /** Only populated when the query ran with `allChannels: true`. */
  channel?: AdsConversionChannel
}

export type AdsConversionEventCountByDayAndAd = {
  date: string
  adId: string | null
  eventType: AdsConversionEventType
  count: number
  /** Only populated when the query ran with `allChannels: true`. */
  channel?: AdsConversionChannel
}

export type AdsConversionCapiStatusCount = {
  capiStatus: AdsConversionCapiStatus
  count: number
}

export type AdsConversionExportSegment = "conversations" | "leads" | "purchases"

export type AdsConversionExportRow = {
  contactId: string
  contactName: string | null
  phoneNumber: string | null
  email: string | null
  adId: string | null
  occurredAt: Date
  /**
   * Only populated when `listExportSegmentRows` ran with `allChannels: true`
   * (the analytics-only "All channels" export mode) — the row's REAL
   * channel, since a single request no longer scopes every row to one
   * channel. Absent for every legacy (single-channel) export call.
   */
  channel?: string
}

export type ExportSegmentRowsResult = {
  rows: Array<AdsConversionExportRow & { id: string }>
  /**
   * Whether another page exists, derived from a `limit + 1` over-fetch
   * rather than `rows.length`.
   */
  hasMore: boolean
}

type DateRangeInput = {
  workspaceId: string
  since: Date
  until: Date
  integrationWhatsappId?: string
  /**
   * Additive channel scoping (Phase 2 generalization). Omitted = existing
   * WhatsApp-only behavior — every pre-Phase-1 caller keeps working
   * unchanged since `channel` is never mixed into the `integrationWhatsappId`
   * predicate below.
   */
  channel?: AdsConversionChannel
  integrationMessengerId?: string
  integrationInstagramId?: string
  /**
   * A LIST of integration ids of the one `channel` being queried (the
   * Analytics dashboard's multi-inbox selection): the counts aggregate
   * exactly those integrations. Interpreted through `channel` (omitted means
   * the whatsapp default, like every other channel-scoped filter here), so
   * it never mixes channels. Takes precedence over the single id of the same
   * channel; empty or omitted leaves the single-id behavior untouched.
   */
  integrationIds?: string[]
  /**
   * "All channels" (Ads Analytics default) — drops the channel eq-filter in
   * `dateRangeEventFilters` entirely instead of resolving to the
   * `DEFAULT_ADS_CONVERSION_CHANNEL` whatsapp fallback. Deliberately a
   * SEPARATE flag rather than an `"all"` `channel` value: `channel` stays a
   * real `AdsConversionChannel` everywhere, so every DB-facing
   * `Record<AdsConversionChannel, ...>`/enum stays exhaustive. Falsy
   * (undefined) keeps every existing caller's query byte-identical.
   */
  allChannels?: boolean
  /**
   * Viewer IANA timezone for the day-bucketed (`...ByDayAndAd`) siblings'
   * `AT TIME ZONE` bucketing — mirrors
   * `message-stats.repository.ts`'s `AT TIME ZONE ${timezone}` pattern.
   * Omitted defaults to `"UTC"` at each call site, so every pre-migration
   * caller keeps its exact prior bucketing behavior. Ignored by the
   * non-day-bucketed siblings (`countCtwaConversationsByAd`,
   * `countAdConversationsByAd`, `countAllChannelConversationsByAd`,
   * `countConversionEventsByAd`, `countByCapiStatus`) — only the [since,
   * until] window (already timezone-anchored by the caller) matters there.
   */
  timezone?: string
  /**
   * Only the rows still on their way out (`pending` or `sending`). The
   * Conversions history holds terminal rows only, so the funnel readers add the
   * in-flight rows from here.
   */
  onlyInFlight?: boolean
}

type AdConversationDateRangeInput = {
  workspaceId: string
  since: Date
  until: Date
  channel: Extract<AdsConversionChannel, AdReferralChannelType>
  integrationMessengerId?: string
  integrationInstagramId?: string
  /** See `DateRangeInput.integrationIds`. */
  integrationIds?: string[]
  /** See `DateRangeInput.timezone`. */
  timezone?: string
}

export type AdsConversionPendingExportInput = {
  workspaceId: string
  segment: "leads" | "purchases"
  since: Date
  until: Date
  adId?: string | null
  integrationWhatsappId?: string
  channel?: AdsConversionChannel
  integrationMessengerId?: string
  integrationInstagramId?: string
  /** Last row of the previous page (`id` is the public `ac_…` id). */
  after?: { occurredAt: Date; id: string }
  limit: number
}

export type AdsConversionPruneInput = {
  /** Terminal rows that ended before this are deletable. */
  updatedBefore: Date
  /** Rows that occurred before this are past the raw retention: no history is kept for them. */
  retentionBefore: Date
  limit: number
}

type ExportSegmentInput = DateRangeInput & {
  segment: AdsConversionExportSegment
  adId?: string | null
  afterId?: string
  limit: number
}

// Mirrors the 3 partial unique indexes on AdsConversionEvent (see the model
// comment in schema/ads-conversion-event.ts): one conflict target per
// channel, each scoped to that channel's own integration FK column via a
// `WHERE channel = '<x>'` target predicate — Drizzle's `onConflictDoNothing`
// forwards `where` straight into `ON CONFLICT (...) WHERE ... DO NOTHING`,
// which is required here since a plain composite target would never match a
// *partial* unique index. "facebook" has no AdsConversionEvent rows (dead
// channel, no partial index for it — see the CHECK constraint), so
// `getConflictTarget` early-returns null for it before ever consulting the
// map below — adding a channel here means adding it to the map AND to
// `AdEligibleInboxChannel`, or this early return needs revisiting.
//
// Map of FACTORY functions (not a module-scope object of pre-built
// ConflictTarget values): building the `sql` where-clauses eagerly at import
// time would run `sql` before test suites that mock
// `@chatbotx.io/database/client` without a `sql` export have a chance to —
// keeping each entry a function preserves that lazy, call-time-only
// evaluation.
type ConflictTarget = { target: IndexColumn[]; where: SQL }

const conflictTargetFactoryByChannel = {
  whatsapp: (): ConflictTarget => ({
    target: [
      adsConversionEventModel.workspaceId,
      adsConversionEventModel.integrationWhatsappId,
      adsConversionEventModel.source,
      adsConversionEventModel.sourceEventId,
    ],
    where: sql`${adsConversionEventModel.channel} = 'whatsapp'`,
  }),
  messenger: (): ConflictTarget => ({
    target: [
      adsConversionEventModel.workspaceId,
      adsConversionEventModel.integrationMessengerId,
      adsConversionEventModel.source,
      adsConversionEventModel.sourceEventId,
    ],
    where: sql`${adsConversionEventModel.channel} = 'messenger'`,
  }),
  instagram: (): ConflictTarget => ({
    target: [
      adsConversionEventModel.workspaceId,
      adsConversionEventModel.integrationInstagramId,
      adsConversionEventModel.source,
      adsConversionEventModel.sourceEventId,
    ],
    where: sql`${adsConversionEventModel.channel} = 'instagram'`,
  }),
} satisfies Record<AdEligibleInboxChannel, () => ConflictTarget>

function getConflictTarget(
  channel: AdsConversionChannel,
): ConflictTarget | null {
  if (channel === "facebook") {
    return null
  }

  return conflictTargetFactoryByChannel[channel]()
}

/**
 * Correlated `EXISTS` scope for `countAdConversationsByAd`/`ByDayAndAd`: an
 * integration owns exactly one inbox, so this matches
 * `contactInbox.inboxId = integration.inboxId AND id = X` the same way the
 * WhatsApp `innerJoin` variants elsewhere in this repository do — expressed
 * as raw SQL instead of a typed `innerJoin` so the messenger/instagram table
 * choice can be a runtime branch without fighting Drizzle's per-table join
 * generics.
 */
type AdReferralChannel = Extract<AdEligibleInboxChannel, AdReferralChannelType>

// Table each ad-referral channel's integration row lives in — shared by
// `adIntegrationScope` and `findAttributionsByAdReferral` so both drive their
// table choice off the same one map entry per channel. A map of FACTORY
// functions (not a module-scope object of table references), same reasoning
// as `conflictTargetFactoryByChannel` above: dereferencing
// `integrationMessengerModel`/`integrationInstagramModel` eagerly at import
// time crashes test suites whose `@chatbotx.io/database/schema` mock
// doesn't export them — keeping each entry a function defers that
// dereference to call time, when only the branch actually taken resolves.
const adReferralIntegrationModelFactoryByChannel = {
  messenger: () => integrationMessengerModel,
  instagram: () => integrationInstagramModel,
} satisfies Record<
  AdReferralChannel,
  () => typeof integrationMessengerModel | typeof integrationInstagramModel
>

function adReferralIntegrationModel(channel: AdReferralChannel) {
  return adReferralIntegrationModelFactoryByChannel[channel]()
}

function adReferralIntegrationId(
  input: Pick<
    AdConversationDateRangeInput,
    "channel" | "integrationMessengerId" | "integrationInstagramId"
  >,
): string | undefined {
  return input.channel === "messenger"
    ? input.integrationMessengerId
    : input.integrationInstagramId
}

function adIntegrationScope(
  input: AdConversationDateRangeInput,
): SQL | undefined {
  const singleId = adReferralIntegrationId(input)
  let integrationIds: string[] | undefined
  if (input.integrationIds?.length) {
    integrationIds = input.integrationIds
  } else if (singleId) {
    integrationIds = [singleId]
  }
  if (!integrationIds) {
    return
  }

  const model = adReferralIntegrationModel(input.channel)
  return sql`EXISTS (SELECT 1 FROM ${model} WHERE ${inArray(model.id, integrationIds)} AND ${model.workspaceId} = ${input.workspaceId} AND ${model.inboxId} = ${contactInboxModel.inboxId})`
}

/**
 * The WhatsApp integrations a CTWA conversation count is scoped to: the
 * `integrationIds` list when the query is for the whatsapp channel (omitted
 * `channel` is whatsapp), else the single `integrationWhatsappId`.
 */
function whatsappIntegrationIds(
  input: Pick<
    DateRangeInput,
    "channel" | "integrationIds" | "integrationWhatsappId"
  >,
): string[] | undefined {
  const channel = input.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL
  if (input.integrationIds?.length && channel === "whatsapp") {
    return input.integrationIds
  }
  return input.integrationWhatsappId ? [input.integrationWhatsappId] : undefined
}

// Event FK column per ads-eligible channel (factories: see
// `conflictTargetFactoryByChannel` for why table columns are not dereferenced
// at import time).
const eventIntegrationColumnByChannel = {
  whatsapp: () => adsConversionEventModel.integrationWhatsappId,
  messenger: () => adsConversionEventModel.integrationMessengerId,
  instagram: () => adsConversionEventModel.integrationInstagramId,
} satisfies Record<AdEligibleInboxChannel, () => unknown>

/**
 * `integrationIds` filter for the event aggregates: the list is matched
 * against the FK column of the query's channel. A channel with no
 * integration FK (the dead "facebook" value) matches nothing rather than
 * silently dropping the narrowing.
 */
function eventIntegrationIdsFilter(input: DateRangeInput): SQL | undefined {
  if (!input.integrationIds?.length) {
    return
  }
  const channel = input.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL
  if (channel === "facebook") {
    return sql`false`
  }
  return inArray(
    eventIntegrationColumnByChannel[channel](),
    input.integrationIds,
  )
}

/**
 * Shared WhatsApp "conversation from a paid ad" filters — the CTWA counterpart
 * of `adConversationBaseFilters`, and the single definition both
 * `countCtwaConversationsByAd` and its day-bucketed sibling build on so the two
 * aggregates cannot drift.
 *
 * No explicit `ContactInbox.channel` filter: `referral.ctwaClid` is written by
 * no channel but WhatsApp, so the predicate is intrinsically scoped.
 */
const ctwaConversationBaseFilters = (input: DateRangeInput) => [
  eq(contactModel.workspaceId, input.workspaceId),
  adConversationPredicate(channelTypes.enum.whatsapp),
  gte(contactInboxModel.firstInteractionAt, input.since),
  lte(contactInboxModel.firstInteractionAt, input.until),
]

const adConversationBaseFilters = (input: AdConversationDateRangeInput) => [
  eq(contactModel.workspaceId, input.workspaceId),
  adConversationPredicate(input.channel),
  gte(contactInboxModel.firstInteractionAt, input.since),
  lte(contactInboxModel.firstInteractionAt, input.until),
  // Channel scoping is REQUIRED (not just an optimization): messenger and
  // instagram share the same ad-referral predicate above, and
  // `ContactInbox.channel` is the only column distinguishing an
  // Instagram-via-Messenger inbox from a genuine Messenger one. Added
  // independent of whether an integration id narrows `adIntegrationScope`
  // below — otherwise a messenger query with no integration id selected
  // would also count instagram ad conversations (and vice versa).
  eq(contactInboxModel.channel, input.channel),
  adIntegrationScope(input),
]

/**
 * Shared `AdsConversionEvent` date-range + integration filters for
 * `countConversionEventsByAd`/`ByDayAndAd`/`countByCapiStatus`.
 *
 * `channel` omitted resolves to `'whatsapp'` — NOT "all channels". Every
 * pre-Phase-1 caller omits it and expects WhatsApp-only numbers; since all
 * pre-migration rows are backfilled `channel='whatsapp'`, the resolved
 * filter returns exactly what those callers always got, while keeping
 * post-flip messenger/instagram events from silently inflating their counts.
 */
const dateRangeEventFilters = (input: DateRangeInput) => {
  // A non-empty `integrationIds` list overrides every single-id predicate (the
  // conversation counts and the spend side already read it that way), so
  // conflicting inputs can never intersect into an empty result.
  const hasIntegrationList = Boolean(input.integrationIds?.length)
  return [
    eq(adsConversionEventModel.workspaceId, input.workspaceId),
    gte(adsConversionEventModel.occurredAt, input.since),
    lte(adsConversionEventModel.occurredAt, input.until),
    input.integrationWhatsappId && !hasIntegrationList
      ? eq(
          adsConversionEventModel.integrationWhatsappId,
          input.integrationWhatsappId,
        )
      : undefined,
    // `allChannels` drops this eq-filter entirely — the ONLY way "no channel
    // filter" is reached. `channel` omitted WITHOUT `allChannels` still
    // resolves to the whatsapp default below, unchanged for every existing
    // caller (insertIgnoreDuplicate's conflict-target selection relies on this
    // same default and is untouched by this flag).
    input.allChannels
      ? undefined
      : eq(
          adsConversionEventModel.channel,
          input.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL,
        ),
    input.integrationMessengerId && !hasIntegrationList
      ? eq(
          adsConversionEventModel.integrationMessengerId,
          input.integrationMessengerId,
        )
      : undefined,
    input.integrationInstagramId && !hasIntegrationList
      ? eq(
          adsConversionEventModel.integrationInstagramId,
          input.integrationInstagramId,
        )
      : undefined,
    eventIntegrationIdsFilter(input),
    input.onlyInFlight
      ? inArray(adsConversionEventModel.capiStatus, inFlightStatuses)
      : undefined,
  ]
}

export const adsConversionEventRepository = {
  async insertIgnoreDuplicate(
    values: AdsConversionEventCreateValues,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    return (await this.insertIgnoreDuplicateOrAlreadySent(values, tx)).inserted
  },

  /**
   * `insertIgnoreDuplicate` for many events of ONE destination (one channel) in
   * one statement, with their per-contact summary rows in a second: the query
   * count does not grow with the rows. For events that carry no order (tag,
   * keyword, reply and template occurrences), so they take no `oncePerOrder`
   * ledger. Returns the rows that were new, in no particular order.
   */
  async insertManyIgnoreDuplicate(
    values: AdsConversionEventCreateValues[],
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel[]> {
    const [first] = values
    if (!first) {
      return []
    }
    const channel = first.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL
    const conflict = getConflictTarget(channel)
    if (!conflict) {
      throw new Error(
        `insertManyIgnoreDuplicate: no dedup unique index for channel "${channel}"`,
      )
    }
    if (
      values.some(
        (row) =>
          (row.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL) !== channel ||
          row.storeOrderId,
      )
    ) {
      throw new Error(
        "insertManyIgnoreDuplicate takes events of one channel and no order",
      )
    }

    // One lock order for every writer: two batches that overlap in opposite
    // order would otherwise wait on each other's speculative index entries.
    const ordered = [...values].sort((a, b) =>
      a.sourceEventId < b.sourceEventId
        ? -1
        : Number(a.sourceEventId > b.sourceEventId),
    )
    const insert = async (client: DatabaseClient) => {
      const rows = await client
        .insert(adsConversionEventModel)
        .values(ordered)
        .onConflictDoNothing({
          target: conflict.target,
          where: conflict.where,
        })
        .returning()
      await contactConversionRepository.recordAdsEventsByIds(
        rows.map((row) => row.id),
        client,
      )
      return rows
    }

    return tx === db ? await db.transaction(insert) : await insert(tx)
  },

  /**
   * `insertIgnoreDuplicate` for an event that may take the `oncePerOrder` ledger
   * (`occurrence`): the ledger row is written in the same transaction as the event.
   * When the order's occurrence is already held (by any way of sending) the event
   * is taken back out, never having been visible, and the holder is returned.
   */
  async insertIgnoreDuplicateOrAlreadySent(
    values: AdsConversionEventCreateValues,
    tx: DatabaseClient = db,
    occurrence?: {
      metaResourceId: string
      source: ConversionSource
    },
  ): Promise<{
    inserted: AdsConversionEventModel | null
    alreadySent?: OrderOccurrenceHolder
  }> {
    // `channel` has a DB default ("whatsapp"), which makes it optional on
    // the insert type — but the conflict target must be picked at the JS
    // layer, so an omitted value here falls back to that same default
    // rather than throwing for a value the DB itself would have defaulted.
    const conflict = getConflictTarget(
      values.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL,
    )
    if (!conflict) {
      throw new Error(
        `insertIgnoreDuplicate: no dedup unique index for channel "${values.channel}"`,
      )
    }

    // The row and its per-contact summary row (`ContactConversion`, which the
    // lifetime contact filters read) are written together: one transaction,
    // joined when the caller already has one.
    const insert = async (client: DatabaseClient) => {
      const [row] = await client
        .insert(adsConversionEventModel)
        .values(values)
        .onConflictDoNothing({
          target: conflict.target,
          where: conflict.where,
        })
        .returning()
      if (row && occurrence && row.storeOrderId) {
        const claim = {
          workspaceId: row.workspaceId,
          channel: row.channel,
          metaResourceId: occurrence.metaResourceId,
          orderId: row.storeOrderId,
          eventType: row.eventType,
          source: occurrence.source,
          originStore: "adsConversion" as const,
          originId: row.id,
        }
        const refused = await conversionOrderOccurrenceRepository.admit(
          [claim],
          client,
        )
        const holder = refused.get(claim)
        if (holder) {
          await client
            .delete(adsConversionEventModel)
            .where(eq(adsConversionEventModel.id, row.id))
          return { inserted: null, alreadySent: holder }
        }
      }
      if (row) {
        await contactConversionRepository.recordAdsEventsByIds([row.id], client)
      }
      return { inserted: row ?? null }
    }

    return tx === db ? await db.transaction(insert) : await insert(tx)
  },

  /**
   * Looks up an event by its deterministic `sourceEventId` (the same unique
   * key `insertIgnoreDuplicate` conflicts on). Used by the generic trigger
   * evaluator's find-or-create path: when the insert is deduped (the event
   * already exists from a previous evaluation), this recovers the row so its
   * `sendConversionEvent` job can still be (re-)enqueued idempotently — the
   * safety net for an enqueue that failed after a prior insert succeeded.
   */
  async findBySourceEventId(
    input: {
      workspaceId: string
      // `integrationWhatsappId` stays for backward compat with existing
      // WhatsApp callers; `channel`/`integrationMessengerId`/
      // `integrationInstagramId` are additive (Phase 2 generalization).
      // `sourceEventId` already embeds the rule + contactInbox id + UTC day,
      // so it is unique per workspace+source on its own — the integration
      // filter is defense-in-depth, not load-bearing, so any one (or none)
      // of the four id fields being provided is enough to disambiguate.
      integrationWhatsappId?: string
      channel?: AdsConversionChannel
      integrationMessengerId?: string
      integrationInstagramId?: string
      source: AdsConversionEventCreateValues["source"]
      sourceEventId: string
    },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    const [row] = await tx
      .select()
      .from(adsConversionEventModel)
      .where(
        and(
          eq(adsConversionEventModel.workspaceId, input.workspaceId),
          eq(adsConversionEventModel.source, input.source),
          eq(adsConversionEventModel.sourceEventId, input.sourceEventId),
          input.integrationWhatsappId
            ? eq(
                adsConversionEventModel.integrationWhatsappId,
                input.integrationWhatsappId,
              )
            : undefined,
          input.channel
            ? eq(adsConversionEventModel.channel, input.channel)
            : undefined,
          input.integrationMessengerId
            ? eq(
                adsConversionEventModel.integrationMessengerId,
                input.integrationMessengerId,
              )
            : undefined,
          input.integrationInstagramId
            ? eq(
                adsConversionEventModel.integrationInstagramId,
                input.integrationInstagramId,
              )
            : undefined,
        ),
      )
      .limit(1)

    return row ?? null
  },

  async findAttributionByCtwaClid(
    input: {
      workspaceId: string
      integrationWhatsappId: string
      ctwaClid: string
    },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventAttribution | null> {
    const [row] = await tx
      .select({
        id: contactInboxModel.id,
        referral: contactInboxModel.referral,
        wabaId: integrationWhatsappModel.wabaId,
      })
      .from(contactInboxModel)
      .innerJoin(
        integrationWhatsappModel,
        and(
          eq(contactInboxModel.inboxId, integrationWhatsappModel.inboxId),
          eq(integrationWhatsappModel.id, input.integrationWhatsappId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .where(
        sql`${contactInboxModel.referral}->>'ctwaClid' = ${input.ctwaClid}`,
      )
      .limit(1)

    return row ?? null
  },

  /**
   * The WhatsApp ad attribution of each of `contactInboxIds` that has a click
   * id, in ONE query for any number of chats: the chat, its referral and the
   * WABA and integration of the inbox it belongs to. A chat the integration
   * does not own, or that no ad reached, has no row.
   */
  async findAttributionsByContactInboxes(
    input: {
      workspaceId: string
      contactInboxIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<WhatsappInboxAttribution[]> {
    if (input.contactInboxIds.length === 0) {
      return []
    }
    return await tx
      .select({
        id: contactInboxModel.id,
        referral: contactInboxModel.referral,
        wabaId: integrationWhatsappModel.wabaId,
        integrationId: integrationWhatsappModel.id,
      })
      .from(contactInboxModel)
      .innerJoin(
        integrationWhatsappModel,
        and(
          eq(contactInboxModel.inboxId, integrationWhatsappModel.inboxId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .where(
        and(
          inArray(contactInboxModel.id, input.contactInboxIds),
          sql`${contactInboxModel.referral}->>'ctwaClid' IS NOT NULL`,
        ),
      )
  },

  /**
   * Messenger/Instagram counterpart to `findAttributionsByContactInboxes`: there
   * is no `ctwaClid` equivalent for CTM/CTID (see plan "Key verified facts"),
   * so attribution keys on the ad-referral fields Meta actually sends
   * (`referral.adId` + `referral.source === "ADS"`, SHORTLINK/ig.me traffic
   * excluded) instead of a click id. One query for any number of chats of the
   * channel; each row carries the integration of its inbox.
   */
  async findAttributionsByAdReferral(
    input: {
      workspaceId: string
      channel: Extract<AdsConversionChannel, AdReferralChannelType>
      contactInboxIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<AdReferralInboxAttribution[]> {
    if (input.contactInboxIds.length === 0) {
      return []
    }
    // Same channel->table map `adIntegrationScope` above drives its EXISTS
    // choice from: one map entry, not a per-channel query block.
    const model = adReferralIntegrationModel(input.channel)

    return await tx
      .select({
        id: contactInboxModel.id,
        referral: contactInboxModel.referral,
        integrationId: model.id,
      })
      .from(contactInboxModel)
      .innerJoin(
        model,
        and(
          eq(contactInboxModel.inboxId, model.inboxId),
          eq(model.workspaceId, input.workspaceId),
        ),
      )
      .where(
        and(
          inArray(contactInboxModel.id, input.contactInboxIds),
          // Channel guard: an IntegrationMessenger and IntegrationInstagram row
          // may reference the same inboxId, so the integration join alone can't
          // stop an instagram contact inbox from being attributed by a messenger
          // rule (or vice versa) — that would insert the conversion event under
          // the wrong channel. The aggregate count queries carry the same guard.
          eq(contactInboxModel.channel, input.channel),
          adConversationPredicate(input.channel),
        ),
      )
  },

  async findWorkspaceEvent(
    input: FindWorkspaceEventInput,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    const [row] = await tx
      .select()
      .from(adsConversionEventModel)
      .where(
        and(
          eq(adsConversionEventModel.id, input.id),
          eq(adsConversionEventModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)

    return row ?? null
  },

  /**
   * Claims up to `limit` stale `pending` rows for a redrive: one statement
   * selects them `FOR UPDATE SKIP LOCKED` (concurrent sweepers take disjoint
   * rows) and moves their `updatedAt` to now, so the claim is also the lease,
   * and a row whose job is alive or whose enqueue fails is not claimed again
   * until it is stale once more. Commit before enqueueing. The oldest rows go
   * first; rows older than `occurredAfter` are never claimed.
   */
  async claimStalePending(
    input: ClaimStalePendingInput,
    tx: DatabaseClient = db,
  ): Promise<Pick<AdsConversionEventModel, "id" | "workspaceId">[]> {
    const stale = tx
      .select({ id: adsConversionEventModel.id })
      .from(adsConversionEventModel)
      .where(
        and(
          eq(adsConversionEventModel.capiStatus, "pending"),
          lt(adsConversionEventModel.updatedAt, input.staleBefore),
          gt(adsConversionEventModel.occurredAt, input.occurredAfter),
        ),
      )
      .orderBy(asc(adsConversionEventModel.updatedAt))
      .limit(input.limit)
      .for("update", { skipLocked: true })

    return await tx
      .update(adsConversionEventModel)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(adsConversionEventModel.capiStatus, "pending"),
          inArray(adsConversionEventModel.id, stale),
        ),
      )
      .returning({
        id: adsConversionEventModel.id,
        workspaceId: adsConversionEventModel.workspaceId,
      })
  },

  /**
   * Up to `limit` `pending` rows whose event time is before `occurredBefore`
   * (past the window Meta accepts), oldest first. They never get a send that
   * Meta would take, so the caller ends them. Reads the pending partial index.
   */
  async listExpiredPending(
    input: { occurredBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<Pick<AdsConversionEventModel, "id" | "workspaceId">[]> {
    return await tx
      .select({
        id: adsConversionEventModel.id,
        workspaceId: adsConversionEventModel.workspaceId,
      })
      .from(adsConversionEventModel)
      .where(
        and(
          eq(adsConversionEventModel.capiStatus, "pending"),
          lt(adsConversionEventModel.occurredAt, input.occurredBefore),
        ),
      )
      .orderBy(asc(adsConversionEventModel.occurredAt))
      .limit(input.limit)
  },

  /**
   * The contacts behind the leads or purchases that are still `pending` (the
   * history holds terminal rows only), oldest event first by `(occurredAt,
   * 'ac_' || id)`: the order of the history export, so the two pages merge. Reads
   * the pending partial index; the filters are the export's own.
   */
  async listPendingExportRows(
    input: AdsConversionPendingExportInput,
    tx: DatabaseClient = db,
  ): Promise<Array<AdsConversionExportRow & { id: string; channel: string }>> {
    const event = adsConversionEventModel
    const publicId = publicIdC(sql`'ac_' || ${event.id}::text`)
    const after = input.after
    return await tx
      .select({
        id: event.id,
        contactId: contactModel.id,
        contactName: contactModel.fullName,
        phoneNumber: contactModel.phoneNumber,
        email: contactModel.email,
        adId: event.adId,
        occurredAt: event.occurredAt,
        channel: event.channel,
      })
      .from(event)
      .innerJoin(
        contactInboxModel,
        eq(contactInboxModel.id, event.contactInboxId),
      )
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(
        and(
          buildCtwaSegmentPredicate({
            segment: input.segment,
            adId: input.adId,
            since: input.since,
            until: input.until,
            workspaceId: input.workspaceId,
            integrationWhatsappId: input.integrationWhatsappId,
            channel: input.channel,
            integrationMessengerId: input.integrationMessengerId,
            integrationInstagramId: input.integrationInstagramId,
          }),
          inArray(event.capiStatus, inFlightStatuses),
          after
            ? afterKeyset({
                occurredAt: event.occurredAt,
                after,
                idAfter: sql`${publicId} > ${after.id}::text COLLATE "C"`,
                direction: "oldestFirst",
              })
            : undefined,
        ),
      )
      .orderBy(asc(event.occurredAt), sql`${publicId} ASC`)
      .limit(input.limit)
  },

  /**
   * Deletes up to `limit` terminal rows that ended before `updatedBefore`, oldest
   * first, in one statement: the batch is locked `FOR UPDATE SKIP LOCKED`, so
   * concurrent prunes take disjoint rows. A row goes only when its history row
   * exists (the guard is in the same statement) or when it is older than the
   * raw retention, which history never keeps. Reads the
   * `AdsConversionEvent_terminal_updatedAt_idx` partial index. Returns the count.
   */
  async pruneTerminal(
    input: AdsConversionPruneInput,
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await pruneTerminalWithHistory(tx, {
      table: adsConversionEventModel,
      originStore: "adsConversion",
      updatedBefore: input.updatedBefore,
      retentionBefore: input.retentionBefore,
      limit: input.limit,
    })
  },

  async updateCapiStatus(
    input: UpdateCapiStatusInput,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    const [row] = await tx
      .update(adsConversionEventModel)
      .set({
        capiStatus: input.to,
        capiSentAt: input.capiSentAt,
        capiError: input.capiError ?? null,
        ...leaseValues.finish,
      })
      .where(
        and(
          eq(adsConversionEventModel.id, input.id),
          eq(adsConversionEventModel.workspaceId, input.workspaceId),
          eq(adsConversionEventModel.capiStatus, input.from),
          input.from === "sending"
            ? eq(adsConversionEventModel.claimToken, input.claimToken)
            : undefined,
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Takes the send lease: only a `pending` row, so a duplicate delivery of the
   * job, a redriven copy or a concurrent sweeper claims nothing while another
   * worker holds it. Returns the claimed row.
   */
  async claimForSending(
    input: AdsLeaseRef,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    const [row] = await tx
      .update(adsConversionEventModel)
      .set(leaseValues.claim(input.claimToken))
      .where(claimable(adsConversionEventModel, input))
      .returning()

    return row ?? null
  },

  /**
   * Stamps the moment the request to Meta is about to start, under the lease,
   * with the database clock. False when the lease is lost: nothing is sent then.
   */
  async markSendStarted(
    input: AdsLeaseRef,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .update(adsConversionEventModel)
      .set(leaseValues.markStarted(adsConversionEventModel))
      .where(leaseHeldBy(adsConversionEventModel, input))
      .returning({ id: adsConversionEventModel.id })

    return row !== undefined
  },

  /**
   * Gives the lease back (`sending` -> `pending`) after a failure that left no
   * doubt about the outcome, so the job's retry can claim the event again. With
   * `onlyUnstarted` only a lease whose request never started moves: the stale
   * sweep's way of recovering a crashed worker that cannot have reached Meta.
   */
  async releaseClaim(
    input: AdsLeaseRef & { onlyUnstarted?: boolean },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel | null> {
    const [row] = await tx
      .update(adsConversionEventModel)
      .set(leaseValues.release)
      .where(leaseHeldBy(adsConversionEventModel, input, input))
      .returning()

    return row ?? null
  },

  /** Up to `limit` `sending` rows claimed longer ago than `olderThanMs` (database clock), oldest first. Reads the sending partial index. */
  async listStaleSending(
    input: { olderThanMs: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventModel[]> {
    return await tx
      .select()
      .from(adsConversionEventModel)
      .where(staleLease(adsConversionEventModel, input.olderThanMs))
      .orderBy(asc(adsConversionEventModel.claimedAt))
      .limit(input.limit)
  },

  async countCtwaConversationsByAd(
    input: DateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<CtwaConversationCountByAd[]> {
    const filters = and(...ctwaConversationBaseFilters(input))
    const whatsappIds = whatsappIntegrationIds(input)
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`
    const rows = whatsappIds
      ? await tx
          .select({
            adId: adIdExpression,
            conversations: count(contactInboxModel.id),
          })
          .from(contactInboxModel)
          .innerJoin(
            integrationWhatsappModel,
            and(
              eq(contactInboxModel.inboxId, integrationWhatsappModel.inboxId),
              inArray(integrationWhatsappModel.id, whatsappIds),
              eq(integrationWhatsappModel.workspaceId, input.workspaceId),
            ),
          )
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(filters)
          .groupBy(adIdExpression)
      : await tx
          .select({
            adId: adIdExpression,
            conversations: count(contactInboxModel.id),
          })
          .from(contactInboxModel)
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(filters)
          .groupBy(adIdExpression)

    return rows.map((row) => ({
      adId: row.adId,
      conversations: Number(row.conversations),
    }))
  },

  async countCtwaConversationsByDayAndAd(
    input: DateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<CtwaConversationCountByDayAndAd[]> {
    const filters = and(...ctwaConversationBaseFilters(input))
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`
    // Explicit date bucketing pinned to `input.timezone` (default "UTC") via
    // AT TIME ZONE — `DATE(col)`/`col::date` depend on the session timezone
    // instead, so the day boundary must be pinned explicitly. Parameterized
    // (never string-interpolated) exactly like
    // `message-stats.repository.ts`'s `AT TIME ZONE ${timezone}`.
    const timezone = input.timezone ?? "UTC"
    // NOTE: every GROUP BY below references this expression by SELECT ordinal
    // (`sql\`1\``, date is always the FIRST selected column) instead of
    // repeating `dateExpression`: the bound `${timezone}` param would render as
    // a DIFFERENT placeholder ($1 in SELECT vs $6 in GROUP BY) and Postgres
    // rejects the two as non-matching expressions.
    const dateExpression = zonedDateKey(
      contactInboxModel.firstInteractionAt,
      timezone,
    )
    const whatsappIds = whatsappIntegrationIds(input)
    const rows = whatsappIds
      ? await tx
          .select({
            date: dateExpression,
            adId: adIdExpression,
            conversations: count(contactInboxModel.id),
          })
          .from(contactInboxModel)
          .innerJoin(
            integrationWhatsappModel,
            and(
              eq(contactInboxModel.inboxId, integrationWhatsappModel.inboxId),
              inArray(integrationWhatsappModel.id, whatsappIds),
              eq(integrationWhatsappModel.workspaceId, input.workspaceId),
            ),
          )
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(filters)
          .groupBy(sql`1`, adIdExpression)
      : await tx
          .select({
            date: dateExpression,
            adId: adIdExpression,
            conversations: count(contactInboxModel.id),
          })
          .from(contactInboxModel)
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(filters)
          .groupBy(sql`1`, adIdExpression)

    return rows.map((row) => ({
      date: row.date,
      adId: row.adId,
      conversations: Number(row.conversations),
    }))
  },

  /**
   * Messenger/Instagram counterpart to `countCtwaConversationsByAd`: same
   * "conversation" definition (one qualifying ContactInbox per ad, bucketed
   * by `firstInteractionAt`) but keyed on the ad-referral predicate
   * (`referral.adId` + `source === "ADS"`) instead of `ctwaClid`, since
   * neither channel has a click-id equivalent.
   */
  async countAdConversationsByAd(
    input: AdConversationDateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<AdConversationCountByAd[]> {
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`

    const rows = await tx
      .select({
        adId: adIdExpression,
        conversations: count(contactInboxModel.id),
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(and(...adConversationBaseFilters(input)))
      .groupBy(adIdExpression)

    return rows.map((row) => ({
      adId: row.adId,
      conversations: Number(row.conversations),
    }))
  },

  /**
   * Day-bucketed sibling of `countAdConversationsByAd` — see its doc comment.
   *
   * Days are bucketed in `input.timezone` (default "UTC"), which the caller
   * resolves to the VIEWER's timezone (see `parseAnalyticsDateRange`) — while
   * Meta Insights buckets spend/impressions in the ad account's reporting
   * timezone (unavoidable, no per-request override). For a viewer whose
   * timezone differs from the ad account's, conversions near midnight can
   * still land on an adjacent chart day relative to the spend row they are
   * merged with — a residual, documented seam, not something bucketing alone
   * can close. See the "RESIDUAL SEAM" note in `ads-date-key.ts`.
   */
  async countAdConversationsByDayAndAd(
    input: AdConversationDateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<AdConversationCountByDayAndAd[]> {
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`
    // Explicit date bucketing pinned to `input.timezone` — see
    // countCtwaConversationsByDayAndAd.
    const timezone = input.timezone ?? "UTC"
    const dateExpression = zonedDateKey(
      contactInboxModel.firstInteractionAt,
      timezone,
    )

    const rows = await tx
      .select({
        date: dateExpression,
        adId: adIdExpression,
        conversations: count(contactInboxModel.id),
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(and(...adConversationBaseFilters(input)))
      .groupBy(sql`1`, adIdExpression)

    return rows.map((row) => ({
      date: row.date,
      adId: row.adId,
      conversations: Number(row.conversations),
    }))
  },

  /**
   * "All channels" (Ads Analytics default) conversation counts — reuses
   * `anyChannelAdConversationPredicate()`, the SAME ctwaClid-OR-ad-referral predicate
   * `buildCtwaSegmentPredicate` already uses for its "both channel and
   * integration omitted" case, rather than a parallel predicate. GROUP BY
   * `(adId, channel)`: per-ad identity stays `adId` upstream — the business
   * layer folds these rows into its `adId`-keyed funnel map, collecting each
   * ad's distinct channel set as a passenger label (spend from Facebook
   * Insights is per-`adId` only, so identity must never split by channel).
   */
  async countAllChannelConversationsByAd(
    input: Pick<DateRangeInput, "workspaceId" | "since" | "until">,
    tx: DatabaseClient = db,
  ): Promise<AllChannelConversationCountByAd[]> {
    const filters = and(
      eq(contactModel.workspaceId, input.workspaceId),
      anyChannelAdConversationPredicate(),
      gte(contactInboxModel.firstInteractionAt, input.since),
      lte(contactInboxModel.firstInteractionAt, input.until),
    )
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`

    const rows = await tx
      .select({
        adId: adIdExpression,
        channel: contactInboxModel.channel,
        conversations: count(contactInboxModel.id),
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(filters)
      .groupBy(adIdExpression, contactInboxModel.channel)

    return rows.map((row) => ({
      adId: row.adId,
      channel: row.channel,
      conversations: Number(row.conversations),
    }))
  },

  /** Day-bucketed sibling of `countAllChannelConversationsByAd` — see its doc comment. */
  async countAllChannelConversationsByDayAndAd(
    input: Pick<DateRangeInput, "workspaceId" | "since" | "until" | "timezone">,
    tx: DatabaseClient = db,
  ): Promise<AllChannelConversationCountByDayAndAd[]> {
    const filters = and(
      eq(contactModel.workspaceId, input.workspaceId),
      anyChannelAdConversationPredicate(),
      gte(contactInboxModel.firstInteractionAt, input.since),
      lte(contactInboxModel.firstInteractionAt, input.until),
    )
    const adIdExpression = sql<
      string | null
    >`${contactInboxModel.referral}->>'adId'`
    // Explicit date bucketing pinned to `input.timezone` — see
    // countCtwaConversationsByDayAndAd.
    const timezone = input.timezone ?? "UTC"
    const dateExpression = zonedDateKey(
      contactInboxModel.firstInteractionAt,
      timezone,
    )

    const rows = await tx
      .select({
        date: dateExpression,
        adId: adIdExpression,
        channel: contactInboxModel.channel,
        conversations: count(contactInboxModel.id),
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(filters)
      .groupBy(sql`1`, adIdExpression, contactInboxModel.channel)

    return rows.map((row) => ({
      date: row.date,
      adId: row.adId,
      channel: row.channel,
      conversations: Number(row.conversations),
    }))
  },

  async countConversionEventsByAd(
    input: DateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventCountByAd[]> {
    const purchaseValueExpression = sql<string | null>`
          SUM(
            CASE
              WHEN ${adsConversionEventModel.eventType} = 'purchase'
              THEN ${adsConversionEventModel.value}
              ELSE NULL
            END
          )
        `

    // Branches on a full select/groupBy pair (not a shared query object with
    // a conditionally-appended column) so the `allChannels`-falsy path stays
    // byte-identical to the pre-"all channels" SQL/args — selecting an
    // ungrouped `channel` column would also be invalid SQL unless it were
    // always added to GROUP BY, which would change every existing caller's
    // query shape. Early-returns (not a shared ternary-merged `rows`
    // variable) so each branch's row shape stays its own concrete type
    // instead of widening to `unknown` through a heterogeneous union.
    if (input.allChannels) {
      const rows = await tx
        .select({
          adId: adsConversionEventModel.adId,
          eventType: adsConversionEventModel.eventType,
          channel: adsConversionEventModel.channel,
          count: count(adsConversionEventModel.id),
          purchaseValue: purchaseValueExpression,
        })
        .from(adsConversionEventModel)
        .where(and(...dateRangeEventFilters(input)))
        .groupBy(
          adsConversionEventModel.adId,
          adsConversionEventModel.eventType,
          adsConversionEventModel.channel,
        )

      return rows.map((row) => ({
        adId: row.adId,
        eventType: row.eventType,
        count: Number(row.count),
        purchaseValue: row.purchaseValue,
        channel: row.channel,
      }))
    }

    const rows = await tx
      .select({
        adId: adsConversionEventModel.adId,
        eventType: adsConversionEventModel.eventType,
        count: count(adsConversionEventModel.id),
        purchaseValue: purchaseValueExpression,
      })
      .from(adsConversionEventModel)
      .where(and(...dateRangeEventFilters(input)))
      .groupBy(adsConversionEventModel.adId, adsConversionEventModel.eventType)

    return rows.map((row) => ({
      adId: row.adId,
      eventType: row.eventType,
      count: Number(row.count),
      purchaseValue: row.purchaseValue,
    }))
  },

  async countConversionEventsByDayAndAd(
    input: DateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionEventCountByDayAndAd[]> {
    // Explicit date bucketing pinned to `input.timezone` — see
    // countCtwaConversationsByDayAndAd.
    const timezone = input.timezone ?? "UTC"
    const dateExpression = zonedDateKey(
      adsConversionEventModel.occurredAt,
      timezone,
    )

    // Same byte-identical-when-falsy, early-return branching as
    // countConversionEventsByAd.
    if (input.allChannels) {
      const rows = await tx
        .select({
          date: dateExpression,
          adId: adsConversionEventModel.adId,
          eventType: adsConversionEventModel.eventType,
          channel: adsConversionEventModel.channel,
          count: count(adsConversionEventModel.id),
        })
        .from(adsConversionEventModel)
        .where(and(...dateRangeEventFilters(input)))
        .groupBy(
          sql`1`,
          adsConversionEventModel.adId,
          adsConversionEventModel.eventType,
          adsConversionEventModel.channel,
        )

      return rows.map((row) => ({
        date: row.date,
        adId: row.adId,
        eventType: row.eventType,
        count: Number(row.count),
        channel: row.channel,
      }))
    }

    const rows = await tx
      .select({
        date: dateExpression,
        adId: adsConversionEventModel.adId,
        eventType: adsConversionEventModel.eventType,
        count: count(adsConversionEventModel.id),
      })
      .from(adsConversionEventModel)
      .where(and(...dateRangeEventFilters(input)))
      .groupBy(
        sql`1`,
        adsConversionEventModel.adId,
        adsConversionEventModel.eventType,
      )

    return rows.map((row) => ({
      date: row.date,
      adId: row.adId,
      eventType: row.eventType,
      count: Number(row.count),
    }))
  },

  async countByCapiStatus(
    input: DateRangeInput,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionCapiStatusCount[]> {
    const rows = await tx
      .select({
        capiStatus: adsConversionEventModel.capiStatus,
        count: count(adsConversionEventModel.id),
      })
      .from(adsConversionEventModel)
      .where(and(...dateRangeEventFilters(input)))
      .groupBy(adsConversionEventModel.capiStatus)

    return rows.map((row) => ({
      capiStatus: row.capiStatus,
      count: Number(row.count),
    }))
  },

  async listExportSegmentRows(
    input: ExportSegmentInput,
    tx: DatabaseClient = db,
  ): Promise<ExportSegmentRowsResult> {
    // Fetch one row beyond the requested page so `hasMore` reflects the RAW
    // fetch rather than the post-slice row count.
    const fetchLimit = input.limit + 1

    if (input.segment === "conversations") {
      const filters = and(
        // Contact is in this query's FROM, so scope by workspace here — the
        // shared predicate omits `Contact.workspaceId` (see ctwa-retarget.ts).
        eq(contactModel.workspaceId, input.workspaceId),
        buildCtwaSegmentPredicate({
          segment: "conversations",
          adId: input.adId,
          since: input.since,
          until: input.until,
          workspaceId: input.workspaceId,
          integrationWhatsappId: input.integrationWhatsappId,
          channel: input.channel,
          integrationMessengerId: input.integrationMessengerId,
          integrationInstagramId: input.integrationInstagramId,
        }),
        input.afterId ? gt(contactInboxModel.id, input.afterId) : undefined,
      )
      const baseSelection = {
        id: contactInboxModel.id,
        contactId: contactModel.id,
        contactName: contactModel.fullName,
        phoneNumber: contactModel.phoneNumber,
        email: contactModel.email,
        adId: sql<string | null>`${contactInboxModel.referral}->>'adId'`,
        occurredAt: contactInboxModel.firstInteractionAt,
      }
      // Integration scope now lives in `buildCtwaSegmentPredicate` (a correlated
      // EXISTS), so the query no longer branches on `integrationWhatsappId`.
      // `allChannels` additionally selects the row's real channel (for the
      // CSV column) — branched the same "add the column only when needed"
      // way as countConversionEventsByAd, keeping the legacy shape/rows
      // returned by every existing caller unchanged.
      const fetchedRows = input.allChannels
        ? await tx
            .select({ ...baseSelection, channel: contactInboxModel.channel })
            .from(contactInboxModel)
            .innerJoin(
              contactModel,
              eq(contactModel.id, contactInboxModel.contactId),
            )
            .where(filters)
            .orderBy(asc(contactInboxModel.id))
            .limit(fetchLimit)
        : await tx
            .select(baseSelection)
            .from(contactInboxModel)
            .innerJoin(
              contactModel,
              eq(contactModel.id, contactInboxModel.contactId),
            )
            .where(filters)
            .orderBy(asc(contactInboxModel.id))
            .limit(fetchLimit)

      const hasMore = fetchedRows.length > input.limit
      const pageRows = hasMore ? fetchedRows.slice(0, input.limit) : fetchedRows

      // `occurredAt` (aliased from `ContactInbox.firstInteractionAt`, a
      // nullable column) is asserted non-null here rather than filtered: the
      // `gte`/`lte` bounds `buildCtwaSegmentPredicate` puts on that same
      // column exclude NULLs under normal SQL three-valued logic, so every
      // row reaching this point already has one. Asserting (not silently
      // dropping) means a future predicate change that broke that guarantee
      // would surface as a thrown error instead of silently losing a row
      // from the export and permanently mis-anchoring the `afterId` cursor
      // (which is derived from this same page's last id by every caller).
      return {
        rows: pageRows.map((row) => {
          if (!row.occurredAt) {
            throw new Error(
              "listExportSegmentRows: conversations row is missing firstInteractionAt despite the predicate's date-range bounds",
            )
          }
          return { ...row, occurredAt: row.occurredAt }
        }),
        hasMore,
      }
    }

    const eventFilters = and(
      buildCtwaSegmentPredicate({
        segment: input.segment,
        adId: input.adId,
        since: input.since,
        until: input.until,
        workspaceId: input.workspaceId,
        integrationWhatsappId: input.integrationWhatsappId,
        channel: input.channel,
        integrationMessengerId: input.integrationMessengerId,
        integrationInstagramId: input.integrationInstagramId,
      }),
      input.afterId ? gt(adsConversionEventModel.id, input.afterId) : undefined,
    )
    const baseEventSelection = {
      id: adsConversionEventModel.id,
      contactId: contactModel.id,
      contactName: contactModel.fullName,
      phoneNumber: contactModel.phoneNumber,
      email: contactModel.email,
      adId: adsConversionEventModel.adId,
      occurredAt: adsConversionEventModel.occurredAt,
    }

    const fetchedEventRows = await (input.allChannels
      ? tx
          .select({
            ...baseEventSelection,
            channel: adsConversionEventModel.channel,
          })
          .from(adsConversionEventModel)
          .innerJoin(
            contactInboxModel,
            eq(contactInboxModel.id, adsConversionEventModel.contactInboxId),
          )
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(eventFilters)
          .orderBy(asc(adsConversionEventModel.id))
          .limit(fetchLimit)
      : tx
          .select(baseEventSelection)
          .from(adsConversionEventModel)
          .innerJoin(
            contactInboxModel,
            eq(contactInboxModel.id, adsConversionEventModel.contactInboxId),
          )
          .innerJoin(
            contactModel,
            eq(contactModel.id, contactInboxModel.contactId),
          )
          .where(eventFilters)
          .orderBy(asc(adsConversionEventModel.id))
          .limit(fetchLimit))

    const hasMoreEvents = fetchedEventRows.length > input.limit
    return {
      rows: hasMoreEvents
        ? fetchedEventRows.slice(0, input.limit)
        : fetchedEventRows,
      hasMore: hasMoreEvents,
    }
  },
}

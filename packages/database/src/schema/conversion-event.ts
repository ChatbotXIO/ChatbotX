import type { PurchaseContentItem } from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  conversionMatchedAsSchema,
  conversionOriginStores,
  conversionPlatforms,
  conversionSources,
  conversionStatPeriods,
  conversionStatuses,
} from "../partials/conversion-event"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { adsConversionEventType } from "./ads-conversion-rule"
import { contactModel } from "./contact"
import { orderModel } from "./order"
import { workspaceModel } from "./workspace"

export const conversionOriginStore = pgEnum(
  "conversionOriginStore",
  conversionOriginStores.enum,
)
export const conversionPlatform = pgEnum(
  "conversionPlatform",
  conversionPlatforms.enum,
)
export const conversionSource = pgEnum(
  "conversionSource",
  conversionSources.enum,
)
export const conversionStatus = pgEnum(
  "conversionStatus",
  conversionStatuses.enum,
)
export const conversionMatchedAs = pgEnum(
  "conversionMatchedAs",
  conversionMatchedAsSchema.enum,
)
export const conversionStatPeriod = pgEnum(
  "conversionStatPeriod",
  conversionStatPeriods.enum,
)

/**
 * Raw conversion history, kept 13 months: a TimescaleDB hypertable by
 * `occurredAt` (30-day chunks, compressed after 70 days, whole chunks dropped
 * after 13 months; the policies live in the migration SQL, as for the
 * `Analytics*Event` hypertables). One row per terminal Meta CAPI / Auto send
 * event, copied by the terminal-transition services in the same transaction as
 * the working-table update; `id` is the deterministic Conversions id
 * (`mc_<MetaCapiEvent.id>`, `ac_<AdsConversionEvent.id>`).
 *
 * Only `workspaceId` is a foreign key (cascade, like the analytics tables):
 * every other link resolves at read time and tolerates deleted rows. No click
 * ids, hashed identifiers, tokens or raw provider payloads are stored here.
 * Workspace purge deletes it through `WORKSPACE_ANALYTICS_HYPERTABLES`.
 */
export const conversionEventModel = pgTable(
  "ConversionEvent",
  {
    // `COLLATE "C"` in the migration (the hand-written part of
    // 20261203050120): drizzle-kit rc.6 has no Postgres collation support, so the
    // schema cannot say it, and the drift check does not see it. The collation
    // makes the keyset order `(occurredAt, id)` the same in the index, in the
    // compressed `orderby` and in the JavaScript merge of the working-table rows;
    // `conversion-read-repositories.test.ts` asserts the column's collation.
    id: text().notNull(),
    occurredAt: timestamp(timestampConfig).notNull(),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    originStore: conversionOriginStore().notNull(),
    originId: text().notNull(),
    platform: conversionPlatform().notNull(),
    destinationKey: text().notNull(),
    channel: text().notNull(),
    // The platform-neutral event name (`purchase`, `lead`, `orderShipped`, ...)
    // when the Meta event name maps to one, otherwise the Meta event name as
    // sent; open text because Meta flow events carry any catalog name.
    event: text().notNull(),
    providerEventName: text().notNull(),
    source: conversionSource().notNull(),
    rawSource: text().notNull(),
    status: conversionStatus().notNull(),
    statusReason: text(),
    value: numeric(),
    currency: text(),
    contactId: bigintAsString(),
    contactInboxId: bigintAsString(),
    matchedAs: conversionMatchedAs(),
    orderId: bigintAsString(),
    externalOrderId: text(),
    importId: bigintAsString(),
    importRow: integer(),
    ruleId: bigintAsString(),
    flowId: bigintAsString(),
    createdById: bigintAsString(),
    resendOfId: text(),
    isTest: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
    adId: text(),
    referralId: bigintAsString(),
    // First terminal write; returned as `receivedAt`. Set only on insert.
    recordedAt: timestamp(timestampConfig).notNull(),
    sentAt: timestamp(timestampConfig),
    errorCode: text(),
    products: jsonb().$type<PurchaseContentItem[]>(),
    // The non-sensitive fields of the working row that the detail reads still
    // need after the working row is pruned. The click id (`ctwaClid`) is not kept.
    integrationId: bigintAsString(),
    wabaId: text(),
    sourceEventId: text(),
    // When the working row was created (the `createdAt` of the original event).
    originCreatedAt: timestamp(timestampConfig),
  },
  (table) => [
    primaryKey({ columns: [table.occurredAt, table.id] }),
    index("ConversionEvent_workspaceId_occurredAt_id_idx").on(
      table.workspaceId,
      table.occurredAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    index("ConversionEvent_workspaceId_destinationKey_occurredAt_idx").on(
      table.workspaceId,
      table.destinationKey,
      table.occurredAt.desc().nullsFirst(),
    ),
    // Exact per-destination probes (newest production `sent` event, the failure
    // sample): by the time the event was delivered, not the time it happened (an
    // old sale a file import sends today is a send of today). The status is an
    // equality key and test sends are not in the index.
    index("ConversionEvent_workspaceId_destKey_status_recordedAt_idx")
      .on(
        table.workspaceId,
        table.destinationKey,
        table.status,
        table.recordedAt.desc().nullsFirst(),
      )
      .where(sql`${table.isTest} = false`),
    index("ConversionEvent_workspaceId_adId_occurredAt_idx")
      .on(table.workspaceId, table.adId, table.occurredAt)
      .where(sql`${table.adId} IS NOT NULL`),
    index("ConversionEvent_workspaceId_contactId_occurredAt_idx")
      .on(
        table.workspaceId,
        table.contactId,
        table.occurredAt.desc().nullsFirst(),
      )
      .where(sql`${table.contactId} IS NOT NULL`),
    index("ConversionEvent_workspaceId_orderId_idx")
      .on(table.workspaceId, table.orderId)
      .where(sql`${table.orderId} IS NOT NULL`),
    index("ConversionEvent_workspaceId_importId_idx")
      .on(table.workspaceId, table.importId)
      .where(sql`${table.importId} IS NOT NULL`),
    // The rule filter of the Events list; only rule-made events carry a rule.
    index("ConversionEvent_workspaceId_ruleId_occurredAt_idx")
      .on(table.workspaceId, table.ruleId, table.occurredAt.desc().nullsFirst())
      .where(sql`${table.ruleId} IS NOT NULL`),
    index("ConversionEvent_originStore_originId_occurredAt_idx").on(
      table.originStore,
      table.originId,
      table.occurredAt,
    ),
  ],
)

/**
 * Daily (and, for days older than the raw retention, monthly) totals of
 * `ConversionEvent`, computed in the workspace time zone by the
 * `conversionStatsRollup` job: a day is recomputed in full from the raw rows
 * (never incremented), so retries and status changes stay exact. An ordinary
 * table: workspace purge drains it. `currency` is `''` when there is none, so
 * the primary key can dedupe it.
 */
export const conversionDailyStatModel = pgTable(
  "ConversionDailyStat",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    period: conversionStatPeriod().notNull(),
    // The workspace-local calendar day (first day of the month for `month`).
    localDate: date({ mode: "string" }).notNull(),
    destinationKey: text().notNull(),
    platform: conversionPlatform().notNull(),
    event: text().notNull(),
    source: conversionSource().notNull(),
    status: conversionStatus().notNull(),
    currency: text().notNull().default(""),
    // The Auto send rule that produced the events; "0" = no rule (a sentinel,
    // like the empty `currency`, so the primary key dedupes rows without one).
    // No foreign key: the totals outlive a deleted rule.
    ruleId: bigintAsString().notNull().default("0"),
    count: bigint({ mode: "number" }).notNull(),
    valueSum: numeric().notNull().default("0"),
    updatedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    // Global housekeeping (fold into months, retention) scans by period and day.
    index("ConversionDailyStat_period_localDate_idx").on(
      table.period,
      table.localDate,
    ),
    // Lifetime counts of a page's destinations. `status` and `count` are key
    // columns (drizzle cannot declare INCLUDE) so the read is an index-only scan.
    index("ConversionDailyStat_workspaceId_destinationKey_status_count_idx").on(
      table.workspaceId,
      table.destinationKey,
      table.status,
      table.count,
    ),
    primaryKey({
      name: "ConversionDailyStat_pkey",
      columns: [
        table.workspaceId,
        table.period,
        table.localDate,
        table.destinationKey,
        table.platform,
        table.event,
        table.source,
        table.status,
        table.currency,
        table.ruleId,
      ],
    }),
  ],
)

/**
 * "This workspace-day changed" marker written with every terminal history
 * write (`ON CONFLICT DO NOTHING`, so a burst into one destination takes no
 * row lock) and deleted by the rollup after it recomputes the day. Stays near
 * empty.
 */
export const conversionStatDirtyModel = pgTable(
  "ConversionStatDirty",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    localDate: date({ mode: "string" }).notNull(),
    markedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "ConversionStatDirty_pkey",
      columns: [table.workspaceId, table.localDate],
    }),
    // The rollup claims the oldest markers first.
    index("ConversionStatDirty_markedAt_idx").on(table.markedAt),
  ],
)

/**
 * Markers the stat rollup has claimed and not yet finished: `claimDirty` moves
 * them here in the same transaction that deletes them from
 * `ConversionStatDirty`, and the rollup deletes each one after the day's
 * recompute. A run that dies mid-way leaves its claims behind; the next run
 * moves claims older than the lease back into `ConversionStatDirty`. Stays
 * near empty.
 */
export const conversionStatClaimModel = pgTable(
  "ConversionStatClaim",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    localDate: date({ mode: "string" }).notNull(),
    claimedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "ConversionStatClaim_pkey",
      columns: [table.workspaceId, table.localDate],
    }),
    // Stale claims are found by age.
    index("ConversionStatClaim_claimedAt_idx").on(table.claimedAt),
  ],
)

/**
 * Progress of the one-off copy of the working tables' terminal rows into
 * `ConversionEvent`: one row per origin store (global, not workspace data).
 * The working-table prune turns on only after `doneAt` is set for both stores.
 */
export const conversionHistoryBackfillModel = pgTable(
  "ConversionHistoryBackfill",
  {
    store: conversionOriginStore().primaryKey(),
    // Keyset cursor of the last origin row copied: the primary key alone, since
    // ids are time-ordered snowflakes (`createId`) and the primary key serves
    // the scan.
    cursorId: bigintAsString(),
    // The summary pass's own progress (Auto send rows created since the backfill
    // began): the last id covered, and the upper id fixed once when that pass
    // starts, so rows that keep arriving cannot move the end of the range.
    summaryCursorId: bigintAsString(),
    summaryUpToId: bigintAsString(),
    // When the backfill began. Rows that ended after this may have been written
    // by pre-deploy code without history, so a final pass copies the terminal
    // rows updated since, before `doneAt` is set.
    startedAt: timestamp(timestampConfig),
    doneAt: timestamp(timestampConfig),
    updatedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
)

/**
 * "This contact has an Auto send conversion of this kind on this UTC day": one
 * row per (contact, event type, ad, channel, integration, day), written when
 * the `AdsConversionEvent` row is created (whatever its later status, as the
 * working-table read counted every row) and never deleted before the contact or
 * the workspace. It answers the lifetime contact filters (`ctwaConversion` and
 * the CTWA retarget leads/purchases segments) by a primary-key probe per
 * contact, without reading the event history. `adId` is `''` when the event has
 * no ad, so the key can dedupe it. Filled for older rows by the history
 * backfill.
 */
export const contactConversionModel = pgTable(
  "ContactConversion",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    eventType: text().notNull(),
    adId: text().notNull().default(""),
    channel: text().notNull(),
    integrationId: bigintAsString().notNull(),
    // The UTC calendar day of the event: the filters' date keys are UTC days.
    occurredDate: date({ mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "ContactConversion_pkey",
      columns: [
        table.workspaceId,
        table.contactId,
        table.eventType,
        table.adId,
        table.channel,
        table.integrationId,
        table.occurredDate,
      ],
    }),
    // The foreign key to `Contact`: a contact delete finds its rows by contact.
    index("ContactConversion_contactId_idx").on(table.contactId),
  ],
)

/**
 * The idempotency keys of Meta events a caller can replay (an Inbox or API send
 * with an `idempotencyKey`, an offline `eventId` or order, an import row, a
 * resend key), kept after the working row is pruned: `MetaCapiEvent` keeps a key
 * only while the row lives (8 days, 63 for an in-store event), and the unique
 * `(workspaceId, channel, sourceKey)` index went with it, so a late replay would
 * have been sent again as a new event. Written in the same transaction as the
 * event; deleted `CONVERSION_IDEMPOTENCY_KEY_RETENTION_DAYS` after receipt
 * (62 days, the longest an event can be accepted for, plus a margin). `originId`
 * names the `MetaCapiEvent` the key first created (its history row answers a
 * replay); it has no foreign key because that row is pruned first.
 */
export const conversionIdempotencyKeyModel = pgTable(
  "ConversionIdempotencyKey",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    channel: text().notNull(),
    sourceKey: text().notNull(),
    originId: bigintAsString().notNull(),
    // The versioned request hash of the first request: a replay with another
    // payload is a conflict. NULL when the creator stored none.
    requestHash: text(),
    createdAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "ConversionIdempotencyKey_pkey",
      columns: [table.workspaceId, table.channel, table.sourceKey],
    }),
    // The prune deletes the oldest keys first.
    index("ConversionIdempotencyKey_createdAt_idx").on(table.createdAt),
  ],
)

/**
 * The ledger of `oncePerOrder`: the one event an order's occurrence (an
 * `eventType` such as `orderShipped` or `purchase`) is allowed to produce on one
 * destination, whichever way it was sent (Auto send rule, manual or API send,
 * offline API, file import). The destination is the Meta resource that owns the
 * dataset (Page, Instagram account, WABA), not the local integration id, so
 * deleting and reconnecting a channel never frees the key; two destinations are
 * two keys. Written in the transaction of the event it admits; a second attempt
 * finds this row and answers `alreadySent` naming the holder. Dies with the
 * order. `originId` names the working row that holds the key (no foreign key:
 * the working row is pruned first).
 */
export const conversionOrderOccurrenceModel = pgTable(
  "ConversionOrderOccurrence",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    channel: text().notNull(),
    metaResourceId: text().notNull(),
    orderId: bigintAsString()
      .notNull()
      .references(() => orderModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    eventType: adsConversionEventType().notNull(),
    source: conversionSource().notNull(),
    originStore: conversionOriginStore().notNull(),
    originId: bigintAsString().notNull(),
    createdAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "ConversionOrderOccurrence_pkey",
      columns: [
        table.workspaceId,
        table.channel,
        table.metaResourceId,
        table.orderId,
        table.eventType,
      ],
    }),
    // The cascade from an order deletion finds its rows by order.
    index("ConversionOrderOccurrence_orderId_idx").on(table.orderId),
  ],
)

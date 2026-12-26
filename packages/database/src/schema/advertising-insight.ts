import {
  bigint,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AdvertisingInsightGrain,
  type AdvertisingInsightLevel,
  type AdvertisingNetwork,
  advertisingInsightGrains,
  advertisingInsightLevels,
} from "../partials/advertising-inventory"
import {
  adsDecimal,
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  advertisingAccountModel,
  advertisingNetwork,
} from "./advertising-inventory"
import { workspaceModel } from "./workspace"

/*
 * Stage 2 PR 3: the provider's own daily and hourly numbers, kept in our
 * database (plan `out/plan/ads-stage-2-sync-alerts-plan.md` §5 PR 3). Derived
 * data, rebuilt from the networks: never copied by templates. Drained by
 * workspace purge (`WORKSPACE_ANALYTICS_HYPERTABLES`, time column `bucketStart`)
 * and by account deletion.
 */

export const advertisingInsightLevel = pgEnum(
  "advertisingInsightLevel",
  advertisingInsightLevels.options as [
    AdvertisingInsightLevel,
    ...AdvertisingInsightLevel[],
  ],
)
export const advertisingInsightGrain = pgEnum(
  "advertisingInsightGrain",
  advertisingInsightGrains.options as [
    AdvertisingInsightGrain,
    ...AdvertisingInsightGrain[],
  ],
)

/** What both bucket tables store, per entity and bucket. Every metric is nullable: a number the network did not send is NULL, never 0. */
const insightColumns = () => ({
  workspaceId: bigintAsString().notNull(),
  network: advertisingNetwork().$type<AdvertisingNetwork>().notNull(),
  advertisingAccountId: bigintAsString().notNull(),
  entityLevel: advertisingInsightLevel().notNull(),
  // The network's key of the entity: the inventory `adKey` for `ad` rows (Google `adGroupId~adId`), the ad group id for `adSet` rows.
  entityKey: text().notNull(),
  // UTC instant of the start of the account-local day (daily) or hour (hourly).
  bucketStart: timestamp(timestampConfig).notNull(),
  providerLocalDate: date({ mode: "string" }).notNull(),
  accountTimezone: text().notNull(),
  currency: text().notNull(),
  metricSetVersion: smallint().notNull(),
  // When the read that produced the row began: the newer read wins an overlap.
  dataAsOf: timestamp(timestampConfig).notNull(),
  syncedAt: timestamp(timestampConfig).notNull().defaultNow(),
  spend: adsDecimal(),
  impressions: bigint({ mode: "number" }),
  clicksAll: bigint({ mode: "number" }),
  linkClicks: bigint({ mode: "number" }),
  messagingConversationsStarted: adsDecimal(),
  newMessagingConversations: adsDecimal(),
  leads: adsDecimal(),
  purchases: adsDecimal(),
  purchaseValue: adsDecimal(),
  comments: adsDecimal(),
  conversions: adsDecimal(),
  conversionsValue: adsDecimal(),
  allConversions: adsDecimal(),
  tiktokDirectMessageConversations: adsDecimal(),
  tiktokMessagingAppConversations: adsDecimal(),
  // Daily only, and never added up across rows (an estimate of unique people).
  reach: bigint({ mode: "number" }),
  frequency: adsDecimal(),
})

/**
 * Provider numbers per entity and local day, a TimescaleDB hypertable by
 * `bucketStart` (30-day chunks, compressed after 35 days, whole chunks dropped
 * after 25 months; the policies live in the migration SQL). No foreign keys (a
 * compressed hypertable cannot take cascades): the account link resolves at
 * read time and every query is scoped by `workspaceId`. Meta corrects numbers
 * for up to 28 days, so routine passes never write into a compressed chunk.
 */
export const advertisingInsightDailyModel = pgTable(
  "AdvertisingInsightDaily",
  insightColumns(),
  (table) => [
    primaryKey({
      name: "AdvertisingInsightDaily_pkey",
      columns: [
        table.workspaceId,
        table.advertisingAccountId,
        table.entityLevel,
        table.entityKey,
        table.bucketStart,
      ],
    }),
    // Account time-range reads and the chunk replacement.
    index("AdvertisingInsightDaily_account_bucket_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
      table.bucketStart,
    ),
  ],
)

/** Provider numbers per entity and local hour: same shape, 7-day chunks, dropped after 90 days. Reach and frequency stay NULL (the hourly breakdown does not give them). */
export const advertisingInsightHourlyModel = pgTable(
  "AdvertisingInsightHourly",
  {
    ...insightColumns(),
    providerLocalHour: smallint().notNull(),
  },
  (table) => [
    primaryKey({
      name: "AdvertisingInsightHourly_pkey",
      columns: [
        table.workspaceId,
        table.advertisingAccountId,
        table.entityLevel,
        table.entityKey,
        table.bucketStart,
      ],
    }),
    index("AdvertisingInsightHourly_account_bucket_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
      table.bucketStart,
    ),
  ],
)

/**
 * What stored insight rows can be trusted: per account, grain, level and metric
 * set version, ONE contiguous interval of time `[coveredFromAt, coveredToAt)`
 * that every committed chunk read to its end. A chunk and this row move in one
 * transaction, so a bucket inside the interval is complete as of its read (an
 * entity without a row had no delivery) and a bucket outside it is unknown,
 * never zero. Hourly coverage stops at the start of the current local hour:
 * future hours are never claimed. A reader must also intersect the interval
 * with the live retention floor (the policies drop whole chunks on their own).
 */
export const advertisingInsightCoverageModel = pgTable(
  "AdvertisingInsightCoverage",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    advertisingAccountId: bigintAsString().notNull(),
    grain: advertisingInsightGrain().notNull(),
    entityLevel: advertisingInsightLevel().notNull(),
    metricSetVersion: smallint().notNull(),
    // The account time zone the buckets were cut in: a changed zone restarts the interval.
    accountTimezone: text().notNull(),
    coveredFromAt: timestamp(timestampConfig).notNull(),
    coveredToAt: timestamp(timestampConfig).notNull(),
    // Start of the read that produced the newest committed chunk.
    dataAsOf: timestamp(timestampConfig).notNull(),
    // Last time the whole correction window was re-read (older days are closed as of this).
    lastCorrectionAt: timestamp(timestampConfig),
    // A correction pass in progress has re-read from here up to now; the older days are still owed (null: none in progress).
    correctionCursorAt: timestamp(timestampConfig),
    // When that pass began: a cursor older than a day is stale (the days above it moved since) and is not resumed.
    correctionStartedAt: timestamp(timestampConfig),
    // How many rows the newest chunk wrote, for the runbook (no customer data).
    lastChunkRowCount: integer(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingInsightCoverage_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingInsightCoverage_scope_key").on(
      table.advertisingAccountId,
      table.grain,
      table.entityLevel,
      table.metricSetVersion,
    ),
    index("AdvertisingInsightCoverage_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    // Retention clipping scans the oldest covered instant per grain.
    index("AdvertisingInsightCoverage_grain_from_idx").on(
      table.grain,
      table.coveredFromAt,
      table.id,
    ),
  ],
)

import {
  index,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  type AdsAttributionState,
  type AdsOrderAcceptedAtSource,
  type AdsOutcomeType,
  adsAttributionStates,
  adsOrderAcceptedAtSources,
  adsOutcomeTypes,
} from "../partials/ads-attribution"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { orderStatus, paymentStatus } from "./order"

export const adsOutcomeTypeEnum = pgEnum(
  "adsOutcomeType",
  adsOutcomeTypes.options as [AdsOutcomeType, ...AdsOutcomeType[]],
)

export const adsAttributionStateEnum = pgEnum(
  "adsAttributionState",
  adsAttributionStates.options as [
    AdsAttributionState,
    ...AdsAttributionState[],
  ],
)

export const adsOrderAcceptedAtSourceEnum = pgEnum(
  "adsOrderAcceptedAtSource",
  adsOrderAcceptedAtSources.options as [
    AdsOrderAcceptedAtSource,
    ...AdsOrderAcceptedAtSource[],
  ],
)

// Partitioned by HASH(workspaceId) in its migration, with no FKs, like
// ContactInfoCapture. Contact deletion and workspace purge remove rows
// explicitly. One row per outcome per attribution version; a write only lands
// when its revision is higher.
export const advertisingAttributionFactModel = pgTable(
  "AdvertisingAttributionFact",
  {
    workspaceId: bigintAsString().notNull(),
    outcomeType: adsOutcomeTypeEnum().notNull(),
    // Message id, `phone:<messageId>` or order id.
    outcomeKey: text().notNull(),
    attributionVersion: text().notNull(),
    outcomeOccurredAt: timestamp(timestampConfig).notNull(),
    contactId: bigintAsString().notNull(),
    // The outcome's own contact inbox.
    contactInboxId: bigintAsString(),
    // The credited inbox and channel: the winning click's, else the outcome's.
    inboxId: bigintAsString(),
    channel: text(),
    state: adsAttributionStateEnum().notNull(),
    network: text(),
    adKey: text(),
    campaignId: text(),
    referralEventId: bigintAsString(),
    // When the winning touch reached us, not the real click time.
    touchAt: timestamp(timestampConfig),
    orderStatus: orderStatus(),
    paymentStatus: paymentStatus(),
    orderAcceptedAt: timestamp(timestampConfig),
    orderAcceptedAtSource: adsOrderAcceptedAtSourceEnum(),
    value: numeric({ precision: 23, scale: 6 }),
    currency: text(),
    revision: bigintAsString().notNull(),
    computedAt: timestamp(timestampConfig).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.outcomeType,
        table.outcomeKey,
        table.attributionVersion,
      ],
      name: "AdvertisingAttributionFact_pkey",
    }),
    // The migration adds INCLUDE (attributionVersion, state, network,
    // contactId, referralEventId) so time reports read the index only;
    // drizzle has no INCLUDE.
    index("AdvertisingAttributionFact_outcome_idx").on(
      table.workspaceId,
      table.outcomeType,
      table.outcomeOccurredAt,
    ),
    // Covering index for the ads reports (Attributed ads and Time report):
    // the migration adds INCLUDE (attributionVersion, state, network, adKey,
    // campaignId, contactId, referralEventId, channel, inboxId, touchAt,
    // orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource,
    // value, currency) so a whole-range report reads the index only; drizzle
    // has no INCLUDE. Built per partition (CONCURRENTLY) and attached.
    index("AdvertisingAttributionFact_report_idx").on(
      table.workspaceId,
      table.outcomeType,
      table.outcomeOccurredAt,
    ),
    index("AdvertisingAttributionFact_contact_idx").on(
      table.workspaceId,
      table.contactId,
    ),
  ],
)

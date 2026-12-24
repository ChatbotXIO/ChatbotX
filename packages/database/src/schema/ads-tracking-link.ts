import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  date,
  index,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { AdsTrackingLinkNetwork } from "../partials/ads-tracking-link"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * A link a seller puts in an ad of a network we cannot read (Zalo Ads, LINE
 * Ads, Telegram Ads). It opens one inbox with the ref `at_<id>`; a customer
 * who arrives through it is logged as an `ad` touch of `network` with the ad
 * key `at:<id>`, so every Ads report counts them. Attribution only: it sends
 * no flow. Seller data, never copied by templates.
 */
export const adsTrackingLinkModel = pgTable(
  "AdsTrackingLink",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    network: text().$type<AdsTrackingLinkNetwork>().notNull(),
    // The ad's name as the seller calls it; unique per workspace.
    name: text().notNull(),
    campaignName: text(),
    // The text a Zalo link pre-fills in the chat box (`prefill_text`); NULL
    // for every other channel. Only the service writes it.
    greeting: text(),
    // NULL for an API-token write and once the member is gone.
    createdById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    // Leads with workspaceId, so it also serves the Workspace cascade lookup.
    uniqueIndex("AdsTrackingLink_workspaceId_name_key").on(
      table.workspaceId,
      table.name,
    ),
    index("AdsTrackingLink_inboxId_idx").on(table.inboxId),
    index("AdsTrackingLink_createdById_idx")
      .on(table.createdById)
      .where(sql`${table.createdById} IS NOT NULL`),
    check(
      "AdsTrackingLink_network_check",
      sql`${table.network} IN ('zalo', 'line', 'telegram')`,
    ),
  ],
)

/**
 * Money a seller spent on a tracking link's ad over whole days of the
 * workspace timezone, typed in or sent by API. Split evenly over its days at
 * read time, the remainder on the last day. Entries of one link never overlap
 * a day and share one currency (the service refuses both).
 */
export const adsCostEntryModel = pgTable(
  "AdsCostEntry",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    trackingLinkId: bigintAsString()
      .notNull()
      .references(() => adsTrackingLinkModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    fromDate: date({ mode: "string" }).notNull(),
    toDate: date({ mode: "string" }).notNull(),
    // In the currency's smallest unit (VND has none: 1 = 1 đ; USD: cents).
    amountMinor: bigint({ mode: "bigint" }).notNull(),
    currency: text().notNull(),
    createdById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    index("AdsCostEntry_workspaceId_idx").on(table.workspaceId),
    index("AdsCostEntry_trackingLinkId_fromDate_idx").on(
      table.trackingLinkId,
      table.fromDate,
    ),
    index("AdsCostEntry_createdById_idx")
      .on(table.createdById)
      .where(sql`${table.createdById} IS NOT NULL`),
    check(
      "AdsCostEntry_dates_check",
      sql`${table.toDate} >= ${table.fromDate}`,
    ),
    check("AdsCostEntry_amount_check", sql`${table.amountMinor} > 0`),
    check("AdsCostEntry_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
)

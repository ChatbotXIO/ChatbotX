import { type AnyColumn, type SQL, sql } from "drizzle-orm"
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { z } from "zod"
import { contactActivityAdProviders } from "../partials/contact-activity"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { contactInboxModel } from "./contact-inbox"
import { workspaceModel } from "./workspace"

/** The ad platforms of a touch: the activity registry's list, so a new platform is added once. */
export const contactReferralEventProviderSchema = contactActivityAdProviders
export type ContactReferralEventProvider = z.infer<
  typeof contactReferralEventProviderSchema
>

// Only "ad" is written today (a tracking-link click is an "ad" touch too, so
// every report reads it); the other types are reserved by the CHECK below.
type ContactReferralEventType = "ad" | "refLink" | "shortLink" | "qr"
/**
 * `wbraid`, `fbclid`, `ttclid` (and `gclid`, `gbraid` on a website) come from
 * the landing page address of a webchat visitor: docs only, not checked on a
 * real payload.
 */
export type ContactReferralClickIdType =
  | "ctwa"
  | "gclid"
  | "gbraid"
  | "wbraid"
  | "fbclid"
  | "ttclid"

/** Provider detail of the touch that has no column of its own. */
type ContactReferralEventMetadata = {
  adTitle?: string | null
  adBody?: string | null
  sourcePlatform?: string | null
  // TikTok: the ad account the clicked ad belongs to.
  advertiserId?: string | null
}

/**
 * The ad key of a touch, in SQL: the ad id, or `adGroupId~adId` for Google;
 * NULL when the ad is unknown. The same rule as `adKeyOf`
 * (business `ads-attribution/fact-payload.ts`), empty strings included. The
 * clicked-ad index is built on this expression, so a query must use it
 * verbatim to reach the index.
 */
export const contactReferralEventAdKeySql = (columns: {
  provider: AnyColumn
  adId: AnyColumn
  adGroupId: AnyColumn
}): SQL =>
  sql`(CASE WHEN ${columns.provider} = 'google' THEN NULLIF(${columns.adGroupId}, '') || '~' || NULLIF(${columns.adId}, '') ELSE NULLIF(${columns.adId}, '') END)`

/**
 * Append-only log of every referral a contact arrived through. Unlike
 * `ContactInbox.referral` (a mutable snapshot of the LAST touch), each row is a
 * full snapshot of one touch and is never merged with an older one. Only
 * `type = "ad"` is written today; `refLink`/`shortLink`/`qr` are reserved.
 */
export const contactReferralEventModel = pgTable(
  "ContactReferralEvent",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // No FK: the `contactInboxId` cascade already removes the row when the
    // contact (or its inbox) is deleted.
    contactId: bigintAsString().notNull(),
    contactInboxId: bigintAsString()
      .notNull()
      .references(() => contactInboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    channel: text().notNull(),
    type: text().$type<ContactReferralEventType>().notNull(),
    provider: text().$type<ContactReferralEventProvider>(),
    // When the touch reached us: the time the carrying message was stored, or
    // the webhook event time for a referral-only event. Never the moment the
    // user clicked the ad (for a Google click, the message that carried it).
    occurredAt: timestamp(timestampConfig).notNull(),
    // Text, not bigint: nullable (a Zalo Google click carries no ad id) and
    // provider-owned.
    adId: text(),
    campaignId: text(),
    adGroupId: text(),
    clickIdType: text().$type<ContactReferralClickIdType>(),
    clickId: text(),
    ref: text(),
    source: text(),
    sourceUrl: text(),
    metadata: jsonb().$type<ContactReferralEventMetadata>(),
    // Retry identity. Click id when the touch has one, else ad id + the
    // carrying event's key — never ad id alone, or repeat clicks would collapse.
    dedupKey: text().notNull(),
  },
  (table) => [
    uniqueIndex(
      "ContactReferralEvent_workspaceId_contactInboxId_dedupKey_key",
    ).on(table.workspaceId, table.contactInboxId, table.dedupKey),
    index("ContactReferralEvent_contactInboxId_idx").using(
      "btree",
      table.contactInboxId.asc().nullsLast(),
    ),
    index("ContactReferralEvent_workspaceId_contactId_occurredAt_idx").on(
      table.workspaceId,
      table.contactId,
      table.occurredAt,
    ),
    // Recent ads of a workspace (filter picker) and ad reports over a date
    // range: both walk this index by time and stop early.
    index("ContactReferralEvent_workspaceId_type_occurredAt_idx")
      .on(table.workspaceId, table.type, table.occurredAt)
      .where(sql`${table.adId} IS NOT NULL`),
    // Ad-customer counts per inbox (Conversions inventory): distinct contacts
    // that arrived through an ad of a provider in a time window.
    index("ContactReferralEvent_workspaceId_provider_adCustomer_idx")
      .on(
        table.workspaceId,
        table.provider,
        table.occurredAt,
        table.contactInboxId,
      )
      .where(sql`${table.type} = 'ad'`),
    // The touch an outcome is credited to: the newest ad touch of a contact
    // inbox in a time range.
    index("ContactReferralEvent_attribution_touch_idx")
      .on(
        table.workspaceId,
        table.contactInboxId,
        table.occurredAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.type} = 'ad'`),
    // Contacts who clicked one ad of one network in a time range (the
    // clicked-ad contact filter). The migration adds INCLUDE (channel,
    // contactInboxId) so channel and inbox scopes are read from the index;
    // drizzle has no INCLUDE.
    index("ContactReferralEvent_clicked_ad_idx")
      .on(
        table.workspaceId,
        table.provider,
        contactReferralEventAdKeySql(table),
        table.occurredAt,
        table.contactId,
      )
      .where(sql`${table.type} = 'ad'`),
    check(
      "ContactReferralEvent_type_check",
      sql`"type" IN ('ad', 'refLink', 'shortLink', 'qr')`,
    ),
    check(
      "ContactReferralEvent_provider_check",
      sql`"provider" IS NULL OR "provider" IN ('meta', 'google', 'tiktok', 'zalo', 'line', 'telegram')`,
    ),
    check(
      "ContactReferralEvent_clickIdType_check",
      sql`"clickIdType" IS NULL OR "clickIdType" IN ('ctwa', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'ttclid')`,
    ),
    check(
      "ContactReferralEvent_clickId_check",
      sql`("clickId" IS NULL) = ("clickIdType" IS NULL)`,
    ),
  ],
)

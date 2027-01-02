import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
} from "drizzle-orm/pg-core"
import { z } from "zod"
import type { OrderSource } from "../partials/ecommerce"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"
import { integrationFacebookAdsModel } from "./integration-facebook-ads"
import { integrationInstagramModel } from "./integration-instagram"
import { integrationMessengerModel } from "./integration-messenger"
import { integrationWhatsappModel } from "./integration-whatsapp"
import { workspaceModel } from "./workspace"

export const adsConversionChannelValues = [
  "whatsapp",
  "facebook",
  "messenger",
  "instagram",
] as const
export const adsConversionEventTypeValues = [
  "lead",
  "purchase",
  "orderCreated",
  "orderShipped",
  "orderDelivered",
  "orderCanceled",
  "orderReturned",
] as const
export const adsConversionRuleValueSourceValues = [
  "none",
  "fixed",
  "orderTotal",
] as const

/**
 * How often an occurrence-triggered rule (tag, keyword, reply, template) sends:
 * once per UTC day of the occurrence per chat (the original behavior), or once
 * for every occurrence. Order and contact-info rules have their own once-only
 * identity and keep `oncePerDay`.
 */
export const adsConversionRuleFrequencyValues = [
  "oncePerDay",
  "everyOccurrence",
] as const

/**
 * Who a rule may send for: only contacts attributed to an ad (the original
 * behavior), or every contact. A channel that only accepts ad customers keeps
 * `adAttributed`.
 */
export const adsConversionRuleAudienceValues = [
  "adAttributed",
  "everyone",
] as const

/**
 * How a rule was last saved: by a signed-in member (`updatedById` names them)
 * or with an API token. Null on rules that predate the audit, so a legacy rule
 * (or a deleted member) is never shown as an API change.
 */
export const adsConversionRuleUpdatedViaValues = ["member", "api"] as const

export const adsConversionChannelSchema = z.enum(adsConversionChannelValues)
export type AdsConversionChannel = z.infer<typeof adsConversionChannelSchema>

export const adsConversionEventTypeSchema = z.enum(adsConversionEventTypeValues)
export type AdsConversionEventType = z.infer<
  typeof adsConversionEventTypeSchema
>

export const adsConversionRuleFrequencySchema = z.enum(
  adsConversionRuleFrequencyValues,
)
export type AdsConversionRuleFrequency = z.infer<
  typeof adsConversionRuleFrequencySchema
>

export const adsConversionRuleAudienceSchema = z.enum(
  adsConversionRuleAudienceValues,
)
export type AdsConversionRuleAudience = z.infer<
  typeof adsConversionRuleAudienceSchema
>

export const adsConversionRuleValueSourceSchema = z.enum(
  adsConversionRuleValueSourceValues,
)
export type AdsConversionRuleValueSource = z.infer<
  typeof adsConversionRuleValueSourceSchema
>

/**
 * Order lifecycle states an `orderStatus` rule listens to. Mirrors the order
 * events the store already announces (`announceOrderEvents`) plus
 * `orderUnpaid`, the creation of an order whose `paymentStatus` is `unpaid`.
 */
export const adsConversionOrderStatusValues = [
  "newOrder",
  "orderUnpaid",
  "orderAccepted",
  "orderShipped",
  "orderConcluded",
  "orderCancelled",
  "orderRefunded",
  "orderPaid",
] as const
export const adsConversionOrderStatusSchema = z.enum(
  adsConversionOrderStatusValues,
)
export type AdsConversionOrderStatus = z.infer<
  typeof adsConversionOrderStatusSchema
>

export const adsConversionContactInfoFieldValues = ["phone", "email"] as const
export type AdsConversionContactInfoField =
  (typeof adsConversionContactInfoFieldValues)[number]

export type AdsConversionRuleTrigger =
  | { type: "templateSent"; templateIds: string[] }
  | { type: "tagApplied"; tagIds: string[] }
  | { type: "keywordMatched"; automatedResponseIds: string[] }
  | { type: "contactReplied"; firstReplyOnly: boolean }
  | {
      type: "orderStatus"
      statuses: AdsConversionOrderStatus[]
      /** Only orders from these sources; absent or empty is every source. */
      sources?: OrderSource[]
    }
  | {
      type: "contactInfoProvided"
      fields: AdsConversionContactInfoField[]
    }

export const adsConversionChannel = pgEnum(
  "adsConversionChannel",
  adsConversionChannelValues,
)

export const adsConversionEventType = pgEnum(
  "adsConversionEventType",
  adsConversionEventTypeValues,
)

export const adsConversionRuleValueSource = pgEnum(
  "adsConversionRuleValueSource",
  adsConversionRuleValueSourceValues,
)

export const adsConversionRuleFrequency = pgEnum(
  "adsConversionRuleFrequency",
  adsConversionRuleFrequencyValues,
)

export const adsConversionRuleAudience = pgEnum(
  "adsConversionRuleAudience",
  adsConversionRuleAudienceValues,
)

export const adsConversionRuleUpdatedVia = pgEnum(
  "adsConversionRuleUpdatedVia",
  adsConversionRuleUpdatedViaValues,
)

export const adsConversionRuleModel = pgTable(
  "AdsConversionRule",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    channel: adsConversionChannel().notNull(),
    integrationWhatsappId: bigintAsString().references(
      () => integrationWhatsappModel.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
    integrationFacebookAdsId: bigintAsString().references(
      () => integrationFacebookAdsModel.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
    // Nullable FK for the "messenger" channel; NULL for other channels.
    integrationMessengerId: bigintAsString().references(
      () => integrationMessengerModel.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
    // Nullable FK for the "instagram" channel; NULL for other channels.
    // integrationInstagramModel backs BOTH the native Instagram login
    // integration and the Instagram-via-Facebook-Page integration, so a
    // single FK covers both packages.
    integrationInstagramId: bigintAsString().references(
      () => integrationInstagramModel.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
    adAccountId: text(),
    eventType: adsConversionEventType().notNull(),
    trigger: jsonb().$type<AdsConversionRuleTrigger>().notNull(),
    markAs: text(),
    enabled: boolean().notNull().default(true),
    // Where the conversion value comes from. Existing rows are `none`, so they
    // keep writing a null value and currency.
    valueSource: adsConversionRuleValueSource().notNull().default("none"),
    // See `adsConversionRuleFrequencyValues`. Existing rows are `oncePerDay`.
    frequency: adsConversionRuleFrequency().notNull().default("oncePerDay"),
    // See `adsConversionRuleAudienceValues`. Existing rows are `adAttributed`.
    audience: adsConversionRuleAudience().notNull().default("adAttributed"),
    // Only for `valueSource = 'fixed'`.
    value: numeric(),
    currency: text(),
    // The member who created / last edited the rule; NULL for API-token
    // mutations, for rules that predate the audit and once the member is gone.
    // `updatedVia` says which of these it is.
    createdById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    updatedById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    updatedVia: adsConversionRuleUpdatedVia(),
  },
  (table) => [
    index("AdsConversionRule_createdById_idx")
      .on(table.createdById)
      .where(sql`${table.createdById} IS NOT NULL`),
    index("AdsConversionRule_updatedById_idx")
      .on(table.updatedById)
      .where(sql`${table.updatedById} IS NOT NULL`),
    check(
      "AdsConversionRule_value_fixed_check",
      sql`(${table.valueSource} = 'fixed') = (${table.value} IS NOT NULL)`,
    ),
    check(
      "AdsConversionRule_currency_valueSource_check",
      sql`(${table.valueSource} = 'fixed') = (${table.currency} IS NOT NULL)`,
    ),
    check(
      "AdsConversionRule_value_nonnegative_check",
      sql`${table.value} IS NULL OR ${table.value} >= 0`,
    ),
    index("AdsConversionRule_workspaceId_channel_enabled_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.channel.asc().nullsLast(),
      table.enabled.asc().nullsLast(),
    ),
  ],
)

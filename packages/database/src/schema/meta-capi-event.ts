import {
  type HashedCapiUserData,
  type MetaCapiActionSource,
  type MetaCapiChannel,
  type MetaCapiContentType,
  type MetaCapiEventName,
  metaCapiChannelSchema,
  type PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { z } from "zod"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { contactModel } from "./contact"
import { contactInboxModel } from "./contact-inbox"
import { conversationModel } from "./conversation"
import { importModel } from "./import"
import { orderModel } from "./order"
import { workspaceModel } from "./workspace"

export {
  type MetaCapiActionSource,
  type MetaCapiContentType,
  type MetaCapiEventName,
  metaCapiActionSourceSchema,
  metaCapiActionSourceValues,
  metaCapiContentTypeSchema,
  metaCapiContentTypeValues,
  metaCapiEventNameSchema,
} from "@chatbotx.io/utils/meta-capi"

export const metaCapiEventSourceValues = [
  "flowStep",
  "triggerAction",
  // "Send test event" from the CAPI settings tab — only ever sent with a
  // test_event_code, never as a production event.
  "manualTest",
  // Sent by a member from the Inbox composer or through the public API.
  "manual",
  // A row of a conversion-events import that matched a contact (so it keeps a
  // `contactInboxId`). `importId` is set at insert and becomes NULL if the
  // import is deleted (SET NULL), so the source never requires it.
  "import",
  // An in-store / offline conversion with no chat contact: `contactInboxId` is
  // NULL and the customer is identified by hashed email / phone only. Rows of
  // an import that matched no contact are also `offline` (with `importId`).
  "offline",
] as const
export const metaCapiStatusValues = [
  "pending",
  // Claimed by exactly one send job (`claimToken`); see `attempt`.
  "sending",
  "sent",
  "failed",
  "skipped_no_scope",
  "skipped_disconnected",
  // WhatsApp business-messaging CAPI requires a ctwa_clid (click-to-WhatsApp
  // ad identifier). Contacts that did not arrive via a CTWA ad have none —
  // this is a Meta constraint, not a transient failure, so it is terminal.
  "skipped_no_identity",
] as const

export const metaCapiEventChannelSchema = metaCapiChannelSchema
export type MetaCapiEventChannel = MetaCapiChannel

export const metaCapiEventSourceSchema = z.enum(metaCapiEventSourceValues)
export type MetaCapiEventSource = z.infer<typeof metaCapiEventSourceSchema>

export const metaCapiStatusSchema = z.enum(metaCapiStatusValues)
export type MetaCapiStatus = z.infer<typeof metaCapiStatusSchema>

export const metaCapiEventModel = pgTable(
  "MetaCapiEvent",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    channel: text().$type<MetaCapiEventChannel>().notNull(),
    // Separate from AdsConversionEvent because that table powers WhatsApp CTWA
    // analytics through non-nullable WhatsApp-specific attribution columns.
    // Polymorphic reference: `channel` discriminates which integration table
    // this id belongs to, so no FK — disconnect flows delete events explicitly.
    integrationId: bigintAsString().notNull(),
    // NULL only for `source = 'offline'` (MetaCapiEvent_offline_contactInbox_check).
    contactInboxId: bigintAsString().references(() => contactInboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    // The contact an in-store event was sent for (`customer.contact`): an offline
    // row has no contact inbox, so the contact link lives here. NULL when the
    // customer was identified by email / phone only, and for chat events (their
    // contact is the contact inbox's). SET NULL: deleting the contact keeps the event.
    contactId: bigintAsString().references(() => contactModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // The ChatbotX order the event reports (an offline or manual send with
    // `orderNumber`); NULL otherwise. Distinct from `orderId` below, which is the
    // free-text id Meta receives. SET NULL: deleting the order keeps the event.
    storeOrderId: bigintAsString().references(() => orderModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    eventName: text().$type<MetaCapiEventName>().notNull(),
    currency: text(),
    contentCategory: text(),
    contentName: text(),
    // Meta `custom_data.order_id`; set by a manual, offline or import event that
    // names an order, NULL otherwise.
    orderId: text(),
    value: numeric(),
    // Meta CAPI `action_source` — see `metaCapiActionSourcePolicy` in
    // `@chatbotx.io/utils/meta-capi` for how each value drives identity and
    // event-catalog selection. Defaulted so existing rows (and existing
    // steps/actions parsing through zod `.default()`) stay `business_messaging`.
    actionSource: text()
      .$type<MetaCapiActionSource>()
      .notNull()
      .default("business_messaging"),
    contentType: text().$type<MetaCapiContentType>(),
    contentIds: jsonb().$type<string[]>(),
    // Order lines of the event (`custom_data.contents[]`: id, quantity, item_price),
    // set by an offline send or an order-based manual event; NULL when none.
    contents: jsonb().$type<PurchaseContentItem[]>(),
    // Hashed identifiers supplied with the event (never plaintext). No
    // `.default()`: NULL means none were supplied.
    userData: jsonb().$type<HashedCapiUserData>(),
    // The member who sent a manual event; NULL for tokens and automations.
    createdById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // The Inbox conversation a manual event was sent from.
    conversationId: bigintAsString().references(() => conversationModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // The conversion-events import that created the row; NULL for every other
    // source. SET NULL so deleting an import keeps the event history.
    importId: bigintAsString().references(() => importModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // The 1-based row of the import file (the header is row 1) the event came from;
    // NULL for every other source. Copied into `ConversionEvent.importRow`.
    importRow: integer(),
    // The event this one re-sends (lineage of a Resend); the original keeps its
    // own row. Self-reference: deleting the original keeps the copy.
    resendOfEventId: bigintAsString().references(
      (): AnyPgColumn => metaCapiEventModel.id,
      { onDelete: "set null", onUpdate: "cascade" },
    ),
    // The dataset the event was sent to, snapshotted at insert so history stays
    // truthful after the destination changes its dataset.
    datasetId: text(),
    // SHA-256 of the versioned canonical payload: an idempotent replay of the
    // same `sourceKey` compares it. NULL for legacy rows and Inbox manual events;
    // offline and resend rows carry one.
    requestHash: text(),
    source: text().$type<MetaCapiEventSource>().notNull(),
    sourceKey: text().notNull(),
    occurredAt: timestamp(timestampConfig).notNull(),
    capiStatus: text().$type<MetaCapiStatus>().notNull().default("pending"),
    capiSentAt: timestamp(timestampConfig),
    capiError: text(),
    // Send generation owned by us (distinct from BullMQ attemptsMade); the job
    // id carries it so a redrive never collides with an older job.
    attempt: integer().notNull().default(0),
    claimToken: text(),
    claimedAt: timestamp(timestampConfig),
    // Stamped right before the request to Meta, under the lease. A stale lease
    // with no stamp never reached Meta and is redriven; one with a stamp may
    // have, and ends as outcomeUnknown (never sent again by the system).
    sendStartedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("MetaCapiEvent_workspaceId_channel_sourceKey_key").on(
      table.workspaceId,
      table.channel,
      table.sourceKey,
    ),
    index("MetaCapiEvent_contactInboxId_idx").using(
      "btree",
      table.contactInboxId.asc().nullsLast(),
    ),
    index("MetaCapiEvent_channel_integrationId_idx").using(
      "btree",
      table.channel.asc().nullsLast(),
      table.integrationId.asc().nullsLast(),
    ),
    index("MetaCapiEvent_contactId_idx")
      .on(table.contactId)
      .where(sql`${table.contactId} IS NOT NULL`),
    index("MetaCapiEvent_storeOrderId_idx")
      .on(table.storeOrderId)
      .where(sql`${table.storeOrderId} IS NOT NULL`),
    index("MetaCapiEvent_createdById_idx")
      .on(table.createdById)
      .where(sql`${table.createdById} IS NOT NULL`),
    index("MetaCapiEvent_conversationId_idx")
      .on(table.conversationId)
      .where(sql`${table.conversationId} IS NOT NULL`),
    index("MetaCapiEvent_importId_idx")
      .on(table.importId)
      .where(sql`${table.importId} IS NOT NULL`),
    index("MetaCapiEvent_resendOfEventId_idx")
      .on(table.resendOfEventId)
      .where(sql`${table.resendOfEventId} IS NOT NULL`),
    // Prune: terminal rows by age (the job also keeps them for the window in
    // which Meta still accepts the event). Partial, so live rows stay out.
    index("MetaCapiEvent_terminal_updatedAt_idx")
      .on(table.updatedAt, table.id)
      .where(sql`${table.capiStatus} NOT IN ('pending', 'sending')`),
    // Sweep: stale `sending` leases (oldest claim first) ...
    index("MetaCapiEvent_sending_claimedAt_idx")
      .on(table.claimedAt)
      .where(sql`${table.capiStatus} = 'sending'`),
    // ... and stranded `pending` rows (least recently touched first).
    index("MetaCapiEvent_pending_updatedAt_idx")
      .on(table.updatedAt)
      .where(sql`${table.capiStatus} = 'pending'`),
    // The Conversions list and aggregates read one workspace's in-flight rows
    // newest first; the two partial indexes above are global by time.
    index("MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx")
      .on(
        table.workspaceId,
        table.occurredAt.desc().nullsFirst(),
        table.id.desc().nullsFirst(),
      )
      .where(sql`${table.capiStatus} IN ('pending', 'sending')`),
    check(
      "MetaCapiEvent_source_check",
      sql`${table.source} IN (${sql.join(
        metaCapiEventSourceValues.map((source) => sql`${source}`),
        sql`, `,
      )})`,
    ),
    check(
      "MetaCapiEvent_capiStatus_check",
      sql`${table.capiStatus} IN (${sql.join(
        metaCapiStatusValues.map((status) => sql`${status}`),
        sql`, `,
      )})`,
    ),
    check(
      "MetaCapiEvent_sending_requires_claim_check",
      sql`${table.capiStatus} <> 'sending' OR (${table.claimToken} IS NOT NULL AND ${table.claimedAt} IS NOT NULL)`,
    ),
    // Bidirectional (NOT NULL-safe: every operand is NULL-free or wrapped).
    check(
      "MetaCapiEvent_offline_contactInbox_check",
      sql`(${table.source} = 'offline') = (${table.contactInboxId} IS NULL)`,
    ),
    check(
      "MetaCapiEvent_offline_identity_check",
      sql`${table.source} <> 'offline' OR (${table.actionSource} = 'physical_store' AND (CASE WHEN jsonb_typeof(${table.userData}->'em') = 'array' THEN jsonb_array_length(${table.userData}->'em') ELSE 0 END > 0 OR CASE WHEN jsonb_typeof(${table.userData}->'ph') = 'array' THEN jsonb_array_length(${table.userData}->'ph') ELSE 0 END > 0))`,
    ),
    check(
      "MetaCapiEvent_importId_source_check",
      sql`${table.importId} IS NULL OR ${table.source} IN ('import', 'offline')`,
    ),
    check(
      "MetaCapiEvent_channel_check",
      sql`"channel" IN ('messenger', 'instagram', 'whatsapp')`,
    ),
    check(
      "MetaCapiEvent_actionSource_check",
      sql`"actionSource" IN ('business_messaging', 'email', 'phone_call', 'chat', 'physical_store', 'system_generated', 'other')`,
    ),
    check(
      "MetaCapiEvent_contentType_check",
      sql`"contentType" IN ('product', 'product_group')`,
    ),
  ],
)

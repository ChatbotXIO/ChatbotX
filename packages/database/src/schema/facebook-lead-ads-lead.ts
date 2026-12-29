import { sql } from "drizzle-orm"
import {
  boolean,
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
import type {
  AdsLeadConversationRoute,
  AdsLeadFailureClass,
  AdsLeadRoute,
  AdsLeadSource,
  AdsLeadState,
  AdsLeadStatus,
} from "../partials/ads-lead"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { contactModel } from "./contact"
import { facebookLeadAdsAutomationModel } from "./facebook-lead-ads-automation"

export const facebookLeadAdsLeadModel = pgTable(
  "FacebookLeadAdsLead",
  {
    ...sharedColumns,
    // Null on a lead of the receipt engine, which keeps the automation it matched
    // in `matchedAutomationId` (no foreign key): deleting an automation then never
    // reaches those rows. Required on a `legacy` row, which the cascade still removes.
    automationId: bigintAsString().references(
      () => facebookLeadAdsAutomationModel.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
    leadgenId: text().notNull(),
    // Form and ad attribution of the lead. `formId`/`adgroupId` come from the
    // leadgen webhook; `formName` from the automation, or the page's form list
    // for an all-forms automation. Null on leads that predate these columns.
    formId: text(),
    formName: text(),
    adgroupId: text(),
    // Ad/ad set/campaign of the lead, read from the Graph Lead object after
    // the claim. Best-effort: Meta omits names the page token cannot read, and
    // leads that predate these columns have none.
    adId: text(),
    adName: text(),
    adsetId: text(),
    adsetName: text(),
    campaignId: text(),
    campaignName: text(),
    contactId: bigintAsString().references(() => contactModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // Owning workspace. No foreign key: the workspace purge deletes by it in bounded
    // batches. Null on rows written before it existed until the backfill fills it;
    // the row trigger sets it from the automation on every insert.
    workspaceId: bigintAsString(),
    network: text().notNull().default("meta"),
    source: text().$type<AdsLeadSource>().notNull().default("form"),
    // `legacy`: written by the first processor, never touched by the receipt engine.
    state: text().$type<AdsLeadState>().notNull().default("legacy"),
    // 1 = written by the first processor of the compatibility release; null = older code.
    engineProtocol: integer(),
    // Markers of the first processor: when it finished, was taken over, last proved it is alive.
    legacyDoneAt: timestamp(timestampConfig),
    legacySupersededAt: timestamp(timestampConfig),
    legacyHeartbeatAt: timestamp(timestampConfig),
    matchedAutomationId: bigintAsString(),
    // The lead's own time at the network; never invented for a legacy row.
    submittedAt: timestamp(timestampConfig),
    receivedAt: timestamp(timestampConfig),
    answers: jsonb(),
    // The click of the ad the lead came from (Google: `gcl_id`); the key a conversion is sent by.
    clickId: text(),
    status: text().$type<AdsLeadStatus>().notNull().default("new"),
    value: numeric({ precision: 20, scale: 6, mode: "string" }),
    currency: text(),
    version: integer().notNull().default(0),
    isTest: boolean().notNull().default(false),
    testStatus: text(),
    recovered: boolean().notNull().default(false),
    erasedAt: timestamp(timestampConfig),
    processingToken: text(),
    processingLeaseUntil: timestamp(timestampConfig),
    nextAttemptAt: timestamp(timestampConfig),
    attempts: integer().notNull().default(0),
    failureClass: text().$type<AdsLeadFailureClass>(),
    failureReason: text(),
    steps: jsonb().notNull().default({}),
    mappingVersion: integer(),
    consent: jsonb(),
    duplicateOf: bigintAsString(),
    route: jsonb().$type<AdsLeadRoute | AdsLeadConversationRoute>(),
    // Conversation leads: one open lead per (workspace, contact, conversation, touch).
    conversationRef: text(),
    // `none` when the conversation has no ad touch.
    touchKey: text(),
    occurrence: integer(),
    closedAt: timestamp(timestampConfig),
  },
  (table) => [
    // Added NOT VALID and never validated: it holds for every new row without a
    // table scan, and no existing row is a conversation lead.
    check(
      "FacebookLeadAdsLead_conversation_parts_check",
      sql`${table.source} <> 'conversation' OR (${table.conversationRef} IS NOT NULL AND ${table.touchKey} IS NOT NULL AND ${table.occurrence} IS NOT NULL)`,
    ),
    // Natural dedup key: Facebook re-delivers leadgen webhooks, so the worker
    // claims each (automation, lead) once via onConflictDoNothing.
    uniqueIndex("FacebookLeadAdsLead_automationId_leadgenId_key").using(
      "btree",
      table.automationId.asc().nullsLast(),
      table.leadgenId.asc().nullsLast(),
    ),
    index("FacebookLeadAdsLead_leadgenId_idx").on(table.leadgenId),
    // One lead per (workspace, network, network lead id) for rows of the receipt
    // engine. A `legacy` row is excluded: history may hold the same lead under two
    // automations, and it is never rewritten.
    uniqueIndex("FacebookLeadAdsLead_identity_key")
      .on(table.workspaceId, table.network, table.leadgenId)
      .where(
        sql`${table.workspaceId} IS NOT NULL AND ${table.state} <> 'legacy'`,
      ),
    // One open conversation lead per contact, conversation and ad touch.
    uniqueIndex("FacebookLeadAdsLead_conversation_open_key")
      .on(
        table.workspaceId,
        table.contactId,
        table.conversationRef,
        table.touchKey,
      )
      .where(
        sql`${table.source} = 'conversation' AND ${table.closedAt} IS NULL`,
      ),
    index("FacebookLeadAdsLead_workspace_submitted_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.submittedAt.desc().nullsLast(),
      table.id.asc().nullsLast(),
    ),
    index("FacebookLeadAdsLead_workspace_status_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.submittedAt.desc().nullsLast(),
    ),
    // The scanner of the receipt engine: rows that are waiting for work.
    index("FacebookLeadAdsLead_scan_idx")
      .on(table.state, table.nextAttemptAt)
      .where(
        sql`${table.state} IN ('received', 'processing', 'partial', 'failed')`,
      ),
    // The workspace backfill walks the rows that still lack a workspace by id.
    index("FacebookLeadAdsLead_workspace_null_idx")
      .on(table.id)
      .where(sql`${table.workspaceId} IS NULL`),
    index("FacebookLeadAdsLead_contactId_idx")
      .on(table.contactId)
      .where(sql`${table.contactId} IS NOT NULL`),
    // Latest lead of a contact (`{{last_lead_id}}` and friends). `nullsFirst()`
    // so the index order equals a plain `ORDER BY "createdAt" DESC`.
    index("FacebookLeadAdsLead_contactId_createdAt_idx").using(
      "btree",
      table.contactId.asc().nullsLast(),
      table.createdAt.desc().nullsFirst(),
    ),
  ],
)

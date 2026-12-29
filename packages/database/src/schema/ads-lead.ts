import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AdsLeadCapabilities,
  type AdsLeadRolloutMode,
  type AdsLeadSignalDestinationTarget,
  type AdsLeadSignalStage,
  type AdsLeadSignalStageChoices,
  type AdsLeadSignalState,
  INITIAL_ADS_LEAD_CAPABILITIES,
} from "../partials/ads-lead"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { facebookLeadAdsLeadModel } from "./facebook-lead-ads-lead"
import { workspaceModel } from "./workspace"

// Tables of the lead engine, created empty by the compatibility release and used by the
// releases after it. Operational data: never copied by templates.

const workspaceIdColumn = () =>
  bigintAsString()
    .notNull()
    .references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

const leadIdColumn = () =>
  bigintAsString()
    .notNull()
    .references(() => facebookLeadAdsLeadModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

/** Every status change of a lead: who, when, from, to, and through what. */
export const adsLeadStatusChangeModel = pgTable(
  "AdsLeadStatusChange",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    leadId: leadIdColumn(),
    fromStatus: text().notNull(),
    toStatus: text().notNull(),
    // The version of the lead this change produced.
    version: integer().notNull(),
    // `ui | api | rule`.
    via: text().notNull(),
    actorUserId: bigintAsString(),
  },
  (table) => [
    index("AdsLeadStatusChange_workspaceId_idx").on(table.workspaceId),
    index("AdsLeadStatusChange_leadId_version_idx").on(
      table.leadId,
      table.version,
    ),
  ],
)

/** Idempotency of a lead write: the first result of a key is returned again. */
export const adsLeadRequestModel = pgTable(
  "AdsLeadRequest",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    actorScope: text().notNull(),
    procedure: text().notNull(),
    idempotencyKey: text().notNull(),
    // Hash of the input: the same key with another input is refused.
    inputFingerprint: text().notNull(),
    leadId: bigintAsString(),
    result: jsonb(),
  },
  (table) => [
    uniqueIndex("AdsLeadRequest_workspaceId_actor_procedure_key_key").on(
      table.workspaceId,
      table.actorScope,
      table.procedure,
      table.idempotencyKey,
    ),
  ],
)

/** One applied field mapping of a lead, so a retry never overwrites a value the contact edited since. */
export const adsLeadMappingOpModel = pgTable(
  "AdsLeadMappingOp",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    leadId: leadIdColumn(),
    fieldKey: text().notNull(),
    appliedAt: timestamp(timestampConfig).notNull(),
  },
  (table) => [
    uniqueIndex("AdsLeadMappingOp_leadId_fieldKey_key").on(
      table.leadId,
      table.fieldKey,
    ),
    index("AdsLeadMappingOp_workspaceId_idx").on(table.workspaceId),
  ],
)

/** An event of a lead, written in the transaction that changed it and delivered later. */
export const adsLeadEventModel = pgTable(
  "AdsLeadEvent",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    leadId: leadIdColumn(),
    // `received | statusChanged`.
    kind: text().notNull(),
    version: integer().notNull(),
    payload: jsonb().notNull(),
    dispatchedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsLeadEvent_leadId_kind_version_key").on(
      table.leadId,
      table.kind,
      table.version,
    ),
    index("AdsLeadEvent_workspaceId_idx").on(table.workspaceId),
    index("AdsLeadEvent_undispatched_idx")
      .on(table.id)
      .where(sql`${table.dispatchedAt} IS NULL`),
  ],
)

/** Where recovery stands for one form of one account: what was last read and when it may run again. */
export const adsLeadSyncStateModel = pgTable(
  "AdsLeadSyncState",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    network: text().notNull(),
    // The account or Page the form belongs to.
    scopeKey: text().notNull(),
    formKey: text().notNull(),
    // Every lead submitted up to here was read.
    coverageWatermark: timestamp(timestampConfig),
    lastSeenAt: timestamp(timestampConfig),
    lastFailureAt: timestamp(timestampConfig),
    failureReason: text(),
    cooldownUntil: timestamp(timestampConfig),
    leaseUntil: timestamp(timestampConfig),
    leaseToken: text(),
  },
  (table) => [
    uniqueIndex("AdsLeadSyncState_workspaceId_scope_form_key").on(
      table.workspaceId,
      table.network,
      table.scopeKey,
      table.formKey,
    ),
  ],
)

/** A test lead we asked a network to create, recorded first so its webhook is classified as a test. */
export const adsLeadTestIntentModel = pgTable(
  "AdsLeadTestIntent",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    network: text().notNull(),
    formKey: text().notNull(),
    // Filled when the network answers.
    leadgenId: text(),
    createdByUserId: bigintAsString(),
    resolvedAt: timestamp(timestampConfig),
  },
  (table) => [
    index("AdsLeadTestIntent_workspaceId_idx").on(table.workspaceId),
    uniqueIndex("AdsLeadTestIntent_workspaceId_network_leadgenId_key")
      .on(table.workspaceId, table.network, table.leadgenId)
      .where(sql`${table.leadgenId} IS NOT NULL`),
  ],
)

/** A lead export: a snapshot of a filter, written to private storage with a short expiry. */
export const adsLeadExportModel = pgTable(
  "AdsLeadExport",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    requestedByUserId: bigintAsString(),
    status: text().notNull().default("queued"),
    // The shape of the filter, never raw search text, names, phones or emails.
    filterShape: jsonb().notNull(),
    snapshotAt: timestamp(timestampConfig).notNull(),
    storageKey: text(),
    rowCount: integer(),
    expiresAt: timestamp(timestampConfig),
    invalidatedAt: timestamp(timestampConfig),
    failureReason: text(),
  },
  (table) => [
    index("AdsLeadExport_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
    ),
  ],
)

/**
 * Which contact a lead identity was linked to; a set per identity, so duplicate leads linked
 * to different contacts are all known. It has no foreign key to the lead, the contact or the
 * workspace, so it outlives an automation delete, a contact delete and a workspace cascade
 * (the workspace purge drains it explicitly). Read by the contact-deletion hook.
 */
export const adsLeadIdentityModel = pgTable(
  "AdsLeadIdentity",
  {
    workspaceId: bigintAsString().notNull(),
    network: text().notNull(),
    leadgenId: text().notNull(),
    contactId: bigintAsString().notNull(),
    firstSeenAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    // The key is the row (no generated id), so a database trigger can copy
    // identities with `ON CONFLICT DO NOTHING`.
    primaryKey({
      name: "AdsLeadIdentity_pkey",
      columns: [
        table.workspaceId,
        table.network,
        table.leadgenId,
        table.contactId,
      ],
    }),
    // The contact-deletion hook finds identities by contact.
    index("AdsLeadIdentity_contactId_idx").on(table.contactId),
  ],
)

/**
 * The tombstone of an erased lead identity: a lead the person asked us to forget is never
 * stored again when the network redelivers it. Keeps ids only. No foreign key, so it outlives
 * the lead rows it blocks.
 */
export const adsLeadErasureModel = pgTable(
  "AdsLeadErasure",
  {
    workspaceId: bigintAsString().notNull(),
    network: text().notNull(),
    leadgenId: text().notNull(),
    erasedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "AdsLeadErasure_pkey",
      columns: [table.workspaceId, table.network, table.leadgenId],
    }),
  ],
)

/**
 * The one-row switch of the lead engine (`id = 1`): which engine accepts new leads, the quiet
 * period after a flip, the minimum protocol of each capability, and the cursor of the workspace
 * backfill. Not workspace data, so the purge never touches it.
 */
export const adsLeadRolloutModel = pgTable(
  "AdsLeadRollout",
  {
    id: integer().primaryKey().default(1),
    mode: text().$type<AdsLeadRolloutMode>().notNull().default("legacy"),
    quietUntil: timestamp(timestampConfig),
    hold: boolean().notNull().default(false),
    holdReason: text(),
    everEnabledAt: timestamp(timestampConfig),
    // Set once by the first protocol-1 heartbeat; proof the compatibility release ran.
    firstProtocol1At: timestamp(timestampConfig),
    capabilities: jsonb()
      .$type<AdsLeadCapabilities>()
      .notNull()
      .default(INITIAL_ADS_LEAD_CAPABILITIES),
    backfillCursor: bigintAsString(),
    backfillLeaseUntil: timestamp(timestampConfig),
    backfillToken: text(),
    backfillDoneAt: timestamp(timestampConfig),
    identityBackfillDoneAt: timestamp(timestampConfig),
    updatedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [check("AdsLeadRollout_singleton_check", sql`${table.id} = 1`)],
)

/** A builder or worker process that told the rollout which protocol it speaks; pruned after an hour. */
export const adsLeadRolloutNodeModel = pgTable(
  "AdsLeadRolloutNode",
  {
    nodeId: text().primaryKey(),
    // `builder | worker`.
    kind: text().notNull(),
    protocol: integer().notNull(),
    build: text(),
    processId: text().notNull(),
    scannerReady: boolean().notNull().default(false),
    lastSeen: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [index("AdsLeadRolloutNode_lastSeen_idx").on(table.lastSeen)],
)

/**
 * The public intake address of one network's lead forms for one ad account (Google: the webhook
 * of a lead form). `publicId` is the unguessable id in the URL; the key the network echoes in
 * each delivery is kept only as a hash and shown once. The workspace and the account are
 * resolved from this row, never from a delivery. Operational data: never copied by templates.
 */
export const adsLeadWebhookEndpointModel = pgTable(
  "AdsLeadWebhookEndpoint",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    network: text().notNull(),
    // The network's id of the ad account the forms belong to (Google: the customer id).
    adAccountId: text().notNull(),
    publicId: text().notNull(),
    keyHash: text().notNull(),
    // The last characters of the key, so a seller can tell which key is in the network's settings.
    keyHint: text().notNull(),
    // After a rotation the old keys still work for a while (each until its own time), so
    // deliveries sent while the new key is being pasted into the network are not lost, even
    // when the key is rotated again meanwhile.
    previousKeys: jsonb()
      .$type<{ hash: string; until: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    lastReceivedAt: timestamp(timestampConfig),
    lastTestReceivedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsLeadWebhookEndpoint_publicId_key").on(table.publicId),
    // Also the leading workspaceId index the purge needs.
    uniqueIndex("AdsLeadWebhookEndpoint_workspaceId_network_account_key").on(
      table.workspaceId,
      table.network,
      table.adAccountId,
    ),
  ],
)

/**
 * Where one ad account reports lead stages: per stage, the conversion action of the network.
 * Operational configuration of the workspace: never copied by templates.
 */
export const adsLeadSignalDestinationModel = pgTable(
  "AdsLeadSignalDestination",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    network: text().notNull(),
    // The network's id of the ad account the leads come from (Google: the customer id).
    adAccountId: text().notNull(),
    stages: jsonb().$type<AdsLeadSignalStageChoices>().notNull(),
    updatedByUserId: bigintAsString(),
  },
  (table) => [
    // Also the leading workspaceId index the purge needs.
    uniqueIndex("AdsLeadSignalDestination_workspaceId_network_account_key").on(
      table.workspaceId,
      table.network,
      table.adAccountId,
    ),
  ],
)

/**
 * One stage of one lead, to be told to a network. It is the outbox and, once a sender claims it,
 * the proof the stage was used: the partial unique index lets a stage exist once unless it was
 * cancelled during the undo hold. What is sent is frozen when the row is made.
 */
export const adsLeadSignalModel = pgTable(
  "AdsLeadSignal",
  {
    ...sharedColumns,
    workspaceId: workspaceIdColumn(),
    leadId: leadIdColumn(),
    network: text().notNull(),
    adAccountId: text().notNull(),
    stage: text().$type<AdsLeadSignalStage>().notNull(),
    state: text().$type<AdsLeadSignalState>().notNull(),
    // A plain category (`noClickId`, `tooOld`, `needsReconnect`, ...), never a vendor text.
    reason: text(),
    // The lead version whose status change made this signal.
    statusVersion: integer().notNull(),
    // When it may be taken (the undo hold, then backoff or an admission delay).
    nextAttemptAt: timestamp(timestampConfig).notNull(),
    attempts: integer().notNull().default(0),
    // Frozen at creation: when the stage happened, its value, where it goes, the click it is about.
    eventTime: timestamp(timestampConfig).notNull(),
    value: numeric({ precision: 20, scale: 6, mode: "string" }),
    currency: text(),
    destination: jsonb().$type<AdsLeadSignalDestinationTarget>(),
    clickId: text(),
    // The network's own record of the delivery (Google: the conversion event id).
    deliveryRef: bigintAsString(),
    sentAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsLeadSignal_leadId_stage_key")
      .on(table.leadId, table.stage)
      .where(sql`${table.state} <> 'cancelled'`),
    index("AdsLeadSignal_workspaceId_leadId_idx").on(
      table.workspaceId,
      table.leadId,
    ),
    // The lead's cascade finds its signals by lead, cancelled ones included.
    index("AdsLeadSignal_leadId_idx").on(table.leadId),
    index("AdsLeadSignal_due_idx")
      .on(table.state, table.nextAttemptAt)
      .where(sql`${table.state} IN ('pending', 'claimed', 'handedOff')`),
  ],
)

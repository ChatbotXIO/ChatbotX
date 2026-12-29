import { sql } from "drizzle-orm"
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  buildAdBillingHoldCondition,
  buildAdBillingUnknownCondition,
  META_AD_BILLING_STATUSES,
} from "../partials/ads-attention"
import {
  type AdvertisingAccessStatus,
  type AdvertisingAccountLifecycle,
  type AdvertisingAuthorizationKind,
  type AdvertisingEntityStatus,
  type AdvertisingNetwork,
  type AdvertisingSyncErrorCategory,
  type AdvertisingSyncJobStatus,
  type AdvertisingSyncKind,
  type AdvertisingSyncStatus,
  type AdvertisingSyncWaitReason,
  advertisingAccessStatuses,
  advertisingAccountLifecycles,
  advertisingAuthorizationKinds,
  advertisingEntityStatuses,
  advertisingNetworks,
  advertisingSyncJobStatuses,
  advertisingSyncKinds,
  advertisingSyncStatuses,
} from "../partials/advertising-inventory"
import {
  adsDecimal,
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

/*
 * Stage 2 PR 1: one durable copy of every ad account, campaign, ad set and ad
 * of a workspace, for Meta, Google and TikTok (plan
 * `out/plan/ads-stage-2-sync-alerts-plan.md` §5 PR 1). All of it is derived
 * data, rebuilt from the networks: never copied by templates. Every table
 * drains in `workspace-purge/tables.ts` child before parent.
 */

export const advertisingNetwork = pgEnum(
  "advertisingNetwork",
  advertisingNetworks.options as [AdvertisingNetwork, ...AdvertisingNetwork[]],
)
export const advertisingEntityStatus = pgEnum(
  "advertisingEntityStatus",
  advertisingEntityStatuses.options as [
    AdvertisingEntityStatus,
    ...AdvertisingEntityStatus[],
  ],
)
export const advertisingAccountLifecycle = pgEnum(
  "advertisingAccountLifecycle",
  advertisingAccountLifecycles.options as [
    AdvertisingAccountLifecycle,
    ...AdvertisingAccountLifecycle[],
  ],
)
export const advertisingAuthorizationKind = pgEnum(
  "advertisingAuthorizationKind",
  advertisingAuthorizationKinds.options as [
    AdvertisingAuthorizationKind,
    ...AdvertisingAuthorizationKind[],
  ],
)
export const advertisingAccessStatus = pgEnum(
  "advertisingAccessStatus",
  advertisingAccessStatuses.options as [
    AdvertisingAccessStatus,
    ...AdvertisingAccessStatus[],
  ],
)
export const advertisingSyncKind = pgEnum(
  "advertisingSyncKind",
  advertisingSyncKinds.options as [
    AdvertisingSyncKind,
    ...AdvertisingSyncKind[],
  ],
)
export const advertisingSyncStatus = pgEnum(
  "advertisingSyncStatus",
  advertisingSyncStatuses.options as [
    AdvertisingSyncStatus,
    ...AdvertisingSyncStatus[],
  ],
)
export const advertisingSyncJobStatus = pgEnum(
  "advertisingSyncJobStatus",
  advertisingSyncJobStatuses.options as [
    AdvertisingSyncJobStatus,
    ...AdvertisingSyncJobStatus[],
  ],
)

const workspaceColumn = () =>
  bigintAsString()
    .notNull()
    .references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

const timestampColumn = () => timestamp(timestampConfig)

/**
 * Per authorization (a workspace's Meta connection, a messaging channel
 * connection, the Google or TikTok connection): did the last account discovery
 * run, so a first failed or empty discovery has a place to be recorded. No
 * foreign key to the authorization (four different tables); the service checks
 * that it belongs to the workspace.
 */
export const advertisingAuthorizationDiscoveryModel = pgTable(
  "AdvertisingAuthorizationDiscovery",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    authorizationKind: advertisingAuthorizationKind().notNull(),
    authorizationId: text().notNull(),
    status: advertisingSyncStatus().notNull().default("idle"),
    claimToken: text(),
    lastHeartbeatAt: timestampColumn(),
    attempts: integer().notNull().default(0),
    nextDiscoveryAt: timestampColumn(),
    lastAttemptAt: timestampColumn(),
    lastTraversalGeneration: integer().notNull().default(0),
    lastCompletedAt: timestampColumn(),
    lastErrorCategory: text().$type<AdvertisingSyncErrorCategory>(),
    // Why the last listing was postponed (`lastErrorCategory` = throttled); null otherwise.
    waitReason: text().$type<AdvertisingSyncWaitReason>(),
    // A rediscovery was asked for (a person, a reconnect, a selection change): a run claimed
    // before this time runs once more right after it ends.
    lastRequestedAt: timestampColumn(),
  },
  (table) => [
    uniqueIndex("AdvertisingAuthorizationDiscovery_authorization_key").on(
      table.workspaceId,
      table.authorizationKind,
      table.authorizationId,
    ),
    // The scanner's due predicate: a waiting row past its time.
    index("AdvertisingAuthorizationDiscovery_due_idx")
      .on(table.nextDiscoveryAt, table.id)
      .where(sql`${table.status} = 'idle'`),
    // A queued workspace whose job was lost.
    index("AdvertisingAuthorizationDiscovery_queued_idx")
      .on(table.updatedAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    // A running workspace whose worker stopped heartbeating.
    index("AdvertisingAuthorizationDiscovery_stalled_idx")
      .on(table.lastHeartbeatAt, table.id)
      .where(sql`${table.status} = 'running'`),
  ],
)

export const advertisingAccountModel = pgTable(
  "AdvertisingAccount",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    // The network's account id (Meta `act_123`, Google customer id, TikTok advertiser id).
    accountKey: text().notNull(),
    name: text(),
    currency: text(),
    timezone: text(),
    lifecycle: advertisingAccountLifecycle().notNull().default("active"),
    status: advertisingEntityStatus().notNull().default("other"),
    providerStatus: text(),
    // Probed per account, e.g. `{ "hourlyInsights": "unknown" }`.
    capabilities: jsonb()
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // Set by report reads: the planner gives recently used accounts the faster cadence.
    lastReportRequestedAt: timestampColumn(),
    firstSeenAt: timestampColumn().defaultNow().notNull(),
    lastSeenAt: timestampColumn(),
    lastSeenGeneration: integer().notNull().default(0),
    tombstonedAt: timestampColumn(),
    // The PlatformCredential row the workspace reads this network with (its owner's own, else the
    // platform's), set by discovery: the planner splits a credential's budget among the
    // workspaces that share THAT credential, not among every workspace of the network.
    credentialId: text(),
  },
  (table) => [
    // The scanner's count of syncing workspaces per network and credential.
    index("AdvertisingAccount_credential_idx")
      .on(table.network, table.credentialId, table.workspaceId)
      .where(
        sql`${table.lifecycle} = 'active' AND ${table.tombstonedAt} IS NULL`,
      ),
    uniqueIndex("AdvertisingAccount_account_key").on(
      table.workspaceId,
      table.network,
      table.accountKey,
    ),
    // Target of the composite foreign keys of the children.
    uniqueIndex("AdvertisingAccount_workspaceId_id_key").on(
      table.workspaceId,
      table.id,
    ),
  ],
)

export const advertisingAccountAccessModel = pgTable(
  "AdvertisingAccountAccess",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    authorizationKind: advertisingAuthorizationKind().notNull(),
    authorizationId: text().notNull(),
    // Google only: the manager account the read goes through.
    loginCustomerId: text(),
    status: advertisingAccessStatus().notNull().default("active"),
    lastVerifiedAt: timestampColumn(),
    lastSeenGeneration: integer().notNull().default(0),
    lastErrorCategory: text().$type<AdvertisingSyncErrorCategory>(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingAccountAccess_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingAccountAccess_path_key").on(
      table.advertisingAccountId,
      table.authorizationKind,
      table.authorizationId,
    ),
    index("AdvertisingAccountAccess_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
  ],
)

/** The fields a campaign, ad set and ad share. */
const entityColumns = () => ({
  name: text(),
  configuredStatus: text(),
  effectiveStatus: text(),
  status: advertisingEntityStatus().notNull().default("other"),
  // The provider's own status text (e.g. Google `primary_status`), kept as sent.
  providerStatus: text(),
  // Why the provider says it is not serving (Google `primary_status_reasons`,
  // Meta `issues_info` codes): short codes only, never free text of a customer.
  statusReasons: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  // Ad review result when the network states one (Google `policy_summary.approval_status`).
  reviewStatus: text(),
  providerCreatedAt: timestampColumn(),
  providerUpdatedAt: timestampColumn(),
  firstSeenAt: timestampColumn().defaultNow().notNull(),
  lastSeenAt: timestampColumn(),
  lastSeenGeneration: integer().notNull().default(0),
  firstMissedAt: timestampColumn(),
  tombstonedAt: timestampColumn(),
  // When the stored values of the fields a mutation result may write (name, statuses, budget,
  // spend cap, schedule, bid) were observed on the network: the start of the sync pass that
  // read them, or the read-back of a write. `lastSeenAt` cannot do this, it is stamped when a
  // pass is applied, after its read. Null = never fenced (older rows).
  observedAt: timestampColumn(),
})

const budgetColumns = () => ({
  dailyBudget: adsDecimal(),
  lifetimeBudget: adsDecimal(),
  spendCap: adsDecimal(),
  budgetCurrency: text(),
})

export const advertisingCampaignModel = pgTable(
  "AdvertisingCampaign",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    campaignKey: text().notNull(),
    objective: text(),
    buyingType: text(),
    ...entityColumns(),
    ...budgetColumns(),
    startAt: timestampColumn(),
    endAt: timestampColumn(),
    // Meta campaign bid strategy (with campaign budget optimization).
    bidStrategy: text(),
    // Google budget identity: the budget's id, whether it is explicitly shared and how
    // many campaigns use it. Null = not read, never a made-up false or 0.
    budgetKey: text(),
    isBudgetShared: boolean(),
    budgetReferenceCount: integer(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingCampaign_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingCampaign_campaign_key").on(
      table.advertisingAccountId,
      table.campaignKey,
    ),
    uniqueIndex("AdvertisingCampaign_account_id_key").on(
      table.advertisingAccountId,
      table.id,
    ),
    index("AdvertisingCampaign_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    // Retention scan of tombstoned rows (bounded cleanup job).
    index("AdvertisingCampaign_tombstoned_idx")
      .on(table.tombstonedAt, table.id)
      .where(sql`${table.tombstonedAt} IS NOT NULL`),
    index("AdvertisingCampaign_problem_idx")
      .on(table.advertisingAccountId, table.campaignKey)
      .where(
        sql`${table.status} IN ('rejected', 'withIssues') AND ${table.tombstonedAt} IS NULL`,
      ),
  ],
)

export const advertisingAdSetModel = pgTable(
  "AdvertisingAdSet",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    advertisingCampaignId: bigintAsString().notNull(),
    adSetKey: text().notNull(),
    // Kept as the network gave it, so a child can be matched before its parent row exists.
    campaignKey: text().notNull(),
    bidStrategy: text(),
    // Meta bid cap or target cost, account currency, major units.
    bidAmount: adsDecimal(),
    billingEvent: text(),
    optimizationGoal: text(),
    ...entityColumns(),
    ...budgetColumns(),
    startAt: timestampColumn(),
    endAt: timestampColumn(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingAdSet_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    foreignKey({
      name: "AdvertisingAdSet_campaign_fkey",
      columns: [table.advertisingAccountId, table.advertisingCampaignId],
      foreignColumns: [
        advertisingCampaignModel.advertisingAccountId,
        advertisingCampaignModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingAdSet_adSet_key").on(
      table.advertisingAccountId,
      table.adSetKey,
    ),
    uniqueIndex("AdvertisingAdSet_account_id_key").on(
      table.advertisingAccountId,
      table.id,
    ),
    index("AdvertisingAdSet_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    index("AdvertisingAdSet_campaign_idx").on(
      table.advertisingAccountId,
      table.advertisingCampaignId,
    ),
    // Retention scan of tombstoned rows (bounded cleanup job).
    index("AdvertisingAdSet_tombstoned_idx")
      .on(table.tombstonedAt, table.id)
      .where(sql`${table.tombstonedAt} IS NOT NULL`),
    index("AdvertisingAdSet_problem_idx")
      .on(table.advertisingAccountId, table.adSetKey)
      .where(
        sql`${table.status} IN ('rejected', 'withIssues') AND ${table.tombstonedAt} IS NULL`,
      ),
  ],
)

/**
 * The root of an ad: key `(workspaceId, network, adKey)`, kept separate from
 * the account and campaign keys (Google `adGroupId~adId`). TikTok identity is
 * `canonicalAdIdOf`; the creative ids a click can carry stay in `aliasKeys`.
 */
export const advertisingAdModel = pgTable(
  "AdvertisingAd",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    adKey: text().notNull(),
    advertisingAccountId: bigintAsString().notNull(),
    advertisingCampaignId: bigintAsString().notNull(),
    advertisingAdSetId: bigintAsString().notNull(),
    campaignKey: text().notNull(),
    adSetKey: text().notNull(),
    creativeKey: text(),
    // Other ids a click or fact may carry for this ad (TikTok creative ids).
    aliasKeys: text().array().notNull().default(sql`'{}'::text[]`),
    ...entityColumns(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingAd_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    foreignKey({
      name: "AdvertisingAd_campaign_fkey",
      columns: [table.advertisingAccountId, table.advertisingCampaignId],
      foreignColumns: [
        advertisingCampaignModel.advertisingAccountId,
        advertisingCampaignModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    foreignKey({
      name: "AdvertisingAd_adSet_fkey",
      columns: [table.advertisingAccountId, table.advertisingAdSetId],
      foreignColumns: [
        advertisingAdSetModel.advertisingAccountId,
        advertisingAdSetModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingAd_ad_key").on(
      table.workspaceId,
      table.network,
      table.adKey,
    ),
    index("AdvertisingAd_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    index("AdvertisingAd_campaign_idx").on(
      table.advertisingAccountId,
      table.advertisingCampaignId,
    ),
    index("AdvertisingAd_adSet_idx").on(
      table.advertisingAccountId,
      table.advertisingAdSetId,
    ),
    // Retention scan of tombstoned rows (bounded cleanup job).
    index("AdvertisingAd_tombstoned_idx")
      .on(table.tombstonedAt, table.id)
      .where(sql`${table.tombstonedAt} IS NOT NULL`),
    index("AdvertisingAd_problem_idx")
      .on(table.advertisingAccountId, table.adKey)
      .where(
        sql`${table.status} IN ('rejected', 'withIssues') AND ${table.tombstonedAt} IS NULL`,
      ),
    // The inventory's billing coverage (Stage 2 PR 2): a live Meta ad waiting for billing, and one of a status the
    // rules do not know. Usually empty, so the check after each pass is an index probe, not a scan of the account.
    // A network that gains an ad billing signal in `AD_BILLING_STATUSES` adds its own pair.
    index("AdvertisingAd_meta_billing_hold_idx")
      .on(table.advertisingAccountId)
      .where(
        sql.raw(buildAdBillingHoldCondition("meta", META_AD_BILLING_STATUSES)),
      ),
    index("AdvertisingAd_meta_billing_unknown_idx")
      .on(table.advertisingAccountId)
      .where(
        sql.raw(
          buildAdBillingUnknownCondition("meta", META_AD_BILLING_STATUSES),
        ),
      ),
  ],
)

/**
 * One row per account and thing synced: when it is due, who owns the running
 * pass (`claimToken`, every write is fenced by it and the generation) and how
 * the last pass ended. The scanner reads only this table.
 */
export const advertisingSyncStateModel = pgTable(
  "AdvertisingSyncState",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    kind: advertisingSyncKind().notNull(),
    status: advertisingSyncStatus().notNull().default("idle"),
    // The queued pass this row waits for: a job carries it and only that job may claim the run
    // (a duplicate or late job finds another token or none).
    queueToken: text(),
    // When a queued pass is taken as lost (its job vanished) and queued again with the same token.
    queueExpiresAt: timestampColumn(),
    // When the row became queued; kept across redrives of a lost job (unlike `queueExpiresAt`),
    // cleared by a claim: a pass queued for long is stranded work (no worker takes it).
    queuedSince: timestampColumn(),
    claimToken: text(),
    lastHeartbeatAt: timestampColumn(),
    attempts: integer().notNull().default(0),
    // Minutes between runs chosen by the cost model; null = waiting for budget.
    cadenceMinutes: integer(),
    nextSyncAt: timestampColumn(),
    lastRequestedAt: timestampColumn(),
    lastAttemptAt: timestampColumn(),
    lastSuccessAt: timestampColumn(),
    lastErrorCategory: text().$type<AdvertisingSyncErrorCategory>(),
    // Why the last pass was postponed (`lastErrorCategory` = throttled): our budget, the
    // network's throttle or our unreachable budget store. Null otherwise.
    waitReason: text().$type<AdvertisingSyncWaitReason>(),
    // Failure evidence kept until a pass reads the account again (genuine recovery, recorded as
    // `AdsAttentionAccount.lastReadRevision`): a failed pass or a stalled worker sets it BEFORE the
    // scheduler queues the account again, so a requeue or a later throttle never erases it.
    // `failureReasonCode` is the category, or `stalled`.
    failingSince: timestampColumn(),
    failureReasonCode: text(),
    currentGeneration: integer().notNull().default(0),
    // Objects the last complete pass saw (campaigns + ad sets + ads).
    lastObjectCount: integer(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingSyncState_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingSyncState_account_kind_key").on(
      table.advertisingAccountId,
      table.kind,
    ),
    index("AdvertisingSyncState_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    // The scanner's due predicate: a waiting row past its time.
    index("AdvertisingSyncState_due_idx")
      .on(table.nextSyncAt, table.id)
      .where(sql`${table.status} = 'idle'`),
    // A queued pass whose job was lost.
    index("AdvertisingSyncState_queued_idx")
      .on(table.queueExpiresAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    // The scanner's stalled-owner predicate.
    index("AdvertisingSyncState_stalled_idx")
      .on(table.lastHeartbeatAt, table.id)
      .where(sql`${table.status} = 'running'`),
  ],
)

/**
 * The async job a person or an agent starts with `ads.syncAdAccount`: polled
 * (`GET`), cancelled, kept 7 days. The `Idempotency-Key` contract (same key and
 * body is the same reply, another body is a conflict) is the one every public
 * route already has (`apiIdempotencyMiddleware`), so no key is stored here.
 */
export const advertisingSyncJobModel = pgTable(
  "AdvertisingSyncJob",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    kind: advertisingSyncKind().notNull(),
    status: advertisingSyncJobStatus().notNull().default("queued"),
    // The user or token that asked (a string id: the actor may be an API token).
    requestedBy: text(),
    // The queued pass of the account this job asked for (or joined): cancelling it stops that pass if no other job waits for it.
    queueToken: text(),
    startedAt: timestampColumn(),
    finishedAt: timestampColumn(),
    errorCategory: text().$type<AdvertisingSyncErrorCategory>(),
    // Objects seen by the pass; no customer data.
    objectCount: integer(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingSyncJob_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    index("AdvertisingSyncJob_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
      table.createdAt,
    ),
    // 7-day retention scan.
    index("AdvertisingSyncJob_createdAt_idx").on(table.createdAt, table.id),
    // Open demand only (a handful of rows, not the week of history): the health poll, the
    // per-account job transitions of a pass and the stranded-job sweep.
    index("AdvertisingSyncJob_open_idx")
      .on(table.workspaceId, table.advertisingAccountId)
      .where(sql`${table.status} IN ('queued', 'running')`),
  ],
)

/**
 * Google `change_status` accelerator, one row per Google ad account. It polls
 * which campaigns, ad groups, ads and budgets changed and hands them to a
 * targeted inventory re-read; the scheduled inventory pass stays the safety
 * net. Same claim shape as `AdvertisingSyncState`; derived data, never copied
 * by templates.
 */
export const advertisingChangeFeedModel = pgTable(
  "AdvertisingChangeFeed",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    advertisingAccountId: bigintAsString().notNull(),
    status: advertisingSyncStatus().notNull().default("idle"),
    queueToken: text(),
    queueExpiresAt: timestampColumn(),
    claimToken: text(),
    lastHeartbeatAt: timestampColumn(),
    attempts: integer().notNull().default(0),
    nextPollAt: timestampColumn(),
    // End (UTC, exclusive) of the last window whose changes are all applied or covered by a reconcile request.
    completedThrough: timestampColumn().notNull(),
    lastPolledAt: timestampColumn(),
    // The last poll that found a change.
    lastChangeAt: timestampColumn(),
    // Minutes between polls; doubles after an empty poll, resets after a change.
    pollIntervalMinutes: integer().notNull().default(10),
    lastErrorCategory: text().$type<AdvertisingSyncErrorCategory>(),
    waitReason: text().$type<AdvertisingSyncWaitReason>(),
    // A window could not be applied exactly (cut list, unresolved parent): a COMPLETE
    // inventory pass whose generation is above this value covers it. Null = nothing outstanding.
    reconcileAfterGeneration: integer(),
  },
  (table) => [
    foreignKey({
      name: "AdvertisingChangeFeed_account_fkey",
      columns: [table.workspaceId, table.advertisingAccountId],
      foreignColumns: [
        advertisingAccountModel.workspaceId,
        advertisingAccountModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("AdvertisingChangeFeed_account_key").on(
      table.advertisingAccountId,
    ),
    index("AdvertisingChangeFeed_workspaceId_account_idx").on(
      table.workspaceId,
      table.advertisingAccountId,
    ),
    // The scanner's due predicate: a waiting row past its time.
    index("AdvertisingChangeFeed_due_idx")
      .on(table.nextPollAt, table.id)
      .where(sql`${table.status} = 'idle'`),
    // A queued poll whose job was lost.
    index("AdvertisingChangeFeed_queued_idx")
      .on(table.queueExpiresAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    // A running poll whose worker stopped heartbeating.
    index("AdvertisingChangeFeed_stalled_idx")
      .on(table.lastHeartbeatAt, table.id)
      .where(sql`${table.status} = 'running'`),
  ],
)

import { createId } from "@chatbotx.io/utils"
import { and, type DatabaseClient, db, eq, inArray, sql } from "../../client"
import {
  AD_BILLING_STATUSES,
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  ADS_ATTENTION_PARENT_KINDS,
  ADS_ATTENTION_PARENT_SUPPRESSED_KINDS,
  type AdsAttentionKind,
  type AdsAttentionSource,
  type AdsAttentionTransition,
  type AdsAttentionVerdict,
  type AdvertisingAccountLifecycle,
  type AdvertisingAuthorizationKind,
  type AdvertisingNetwork,
  type AdvertisingSyncErrorCategory,
  type AdvertisingSyncStatus,
  buildAdBillingHoldCondition,
  buildAdBillingUnknownCondition,
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
} from "../../partials"
import {
  adsAttentionAccountModel,
  adsAttentionChangeModel,
  adsAttentionEventModel,
  adsAttentionItemModel,
  adsAttentionWebhookSummaryModel,
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingSyncStateModel,
  conditionModel,
  webhookModel,
  workspaceModel,
} from "../../schema"
import { splitIntoBatches } from "../advertising-inventory/split-into-batches"
import type { AdsAttentionAccountKey } from "./gate"

/*
 * Every function that writes takes the caller's transaction: the caller holds
 * the account's gate (`adsAttentionGateRepository`) for the whole of it, which
 * is what orders the writes of one account. Nothing here compares timestamps.
 */

/** What an attention item is about: the columns of its unique key. */
export type AdsAttentionSubject = AdsAttentionAccountKey & {
  subjectKey: string
  kind: AdsAttentionKind
}

/** One write of an item: its revision (allocated under the gate), the observation time (metadata) and the writer that observed it. */
export type AdsAttentionItemWrite = AdsAttentionSubject & {
  revision: number
  observedAt: Date
  source: AdsAttentionSource
}

/** A verdict an inventory pass produced, waiting to be applied (`AdsAttentionChange`). */
export type AdsAttentionChangeWrite = {
  subjectKey: string
  kind: AdsAttentionKind
  verdict: Exclude<AdsAttentionVerdict, "unknown">
  reasonCode: string | null
  revision: number
  observedAt: Date
}

export type AdsAttentionBillingSource = "discovery" | "inventory"

/** What the health scanner reads of one account: its lifecycle, its inventory sync state (null = none yet) and its access paths. */
export type AdsAttentionAccountSyncHealth = {
  lifecycle: AdvertisingAccountLifecycle
  isTombstoned: boolean
  activeAccessCount: number
  /**
   * The authorizations of the active access paths, at most
   * `ACTIVE_AUTHORIZATION_LIMIT` (fewer than `activeAccessCount` = cut).
   */
  activeAuthorizations: { kind: AdvertisingAuthorizationKind; id: string }[]
  hasReconnectRequiredAccess: boolean
  /** The revision of the last pass that read the account (0 = none recorded). */
  lastReadRevision: number
  syncState: {
    status: AdvertisingSyncStatus
    lastHeartbeatAt: Date | null
    queuedSince: Date | null
    nextSyncAt: Date | null
    cadenceMinutes: number | null
    failingSince: Date | null
    failureReasonCode: string | null
    lastErrorCategory: AdvertisingSyncErrorCategory | null
  } | null
}

/** Active access paths the health check reads per account; an account with more is never judged from connection states. */
export const ACTIVE_AUTHORIZATION_LIMIT = 20

/** Keys per statement of a lookup by subject keys (the unique index's prefix + `= ANY`). */
const SUBJECT_LOOKUP_BATCH_SIZE = 1000
/** Rows per multi-row insert; a change binds 10 values. */
const CHANGE_INSERT_BATCH_SIZE = 500

const buildAccountCondition = (
  table: typeof adsAttentionItemModel | typeof adsAttentionChangeModel,
  key: AdsAttentionAccountKey,
) =>
  and(
    eq(table.workspaceId, key.workspaceId),
    eq(table.network, key.network),
    eq(table.adAccountKey, key.adAccountKey),
  )

const buildItemSubjectCondition = (subject: AdsAttentionSubject) =>
  and(
    buildAccountCondition(adsAttentionItemModel, subject),
    eq(adsAttentionItemModel.subjectKey, subject.subjectKey),
    eq(adsAttentionItemModel.kind, subject.kind),
  )

/** The ON CONFLICT target of an item, built per call (not at import). */
const buildItemSubjectColumns = () => [
  adsAttentionItemModel.workspaceId,
  adsAttentionItemModel.network,
  adsAttentionItemModel.adAccountKey,
  adsAttentionItemModel.subjectKey,
  adsAttentionItemModel.kind,
]

/** Inside ON CONFLICT DO UPDATE the stored row is the table: true when it is resolved. Built per call. */
const buildStoredResolvedCondition = () =>
  sql.raw(`"AdsAttentionItem"."state" = 'resolved'`)

/**
 * The episode of the account's open parent item (`accountUnavailable` /
 * `reconnect`) when `write` is a child opening those kinds hide from webhooks,
 * else null: read under the caller's gate, so it is the parent state at the
 * transition (one lookup on the unique index).
 */
const buildSuppressingEpisode = (
  write: AdsAttentionItemWrite,
  transition: AdsAttentionTransition,
) => {
  const isSuppressible =
    transition === "opened" &&
    write.subjectKey !== ADS_ATTENTION_ACCOUNT_SUBJECT &&
    (
      ADS_ATTENTION_PARENT_SUPPRESSED_KINDS as readonly AdsAttentionKind[]
    ).includes(write.kind)
  if (!isSuppressible) {
    return null
  }
  return sql`(
    SELECT parent."episodeId" FROM ${adsAttentionItemModel} AS parent
    WHERE parent."workspaceId" = ${write.workspaceId}
      AND parent."network" = ${write.network}
      AND parent."adAccountKey" = ${write.adAccountKey}
      AND parent."subjectKey" = ${ADS_ATTENTION_ACCOUNT_SUBJECT}
      AND parent."kind" IN (${sql.join(
        ADS_ATTENTION_PARENT_KINDS.map(
          (kind) => sql`${kind}::"adsAttentionKind"`,
        ),
        sql`, `,
      )})
      AND parent."state" = 'open'
    ORDER BY parent."id"
    LIMIT 1
  )`
}

/**
 * The webhooks whose active, not disabled `adsAttention` condition selects the
 * transition right now (the one matching rule; scopes are explicit, so `all`
 * matches any value), as a sorted array: frozen on the outbox row. One
 * statement over the workspace's webhooks (at most 100, `Webhook_workspaceId_idx`)
 * and their conditions (`Condition_webhookId_idx`).
 */
const buildRecipientWebhookIds = (
  write: AdsAttentionItemWrite,
  transition: AdsAttentionTransition,
) => sql`ARRAY(
    SELECT webhook."id" FROM ${webhookModel} AS webhook
    JOIN ${conditionModel} AS "webhookCondition" ON "webhookCondition"."webhookId" = webhook."id"
    WHERE webhook."workspaceId" = ${write.workspaceId}
      AND webhook."active" = true
      AND webhook."disabledAt" IS NULL
      AND "webhookCondition"."type" = ${WEBHOOK_ADS_ATTENTION_CONDITION_TYPE}
      AND "webhookCondition"."value" -> 'events' @> jsonb_build_array(${transition}::text)
      AND (
        "webhookCondition"."value" ->> 'networkScope' = 'all'
        OR "webhookCondition"."value" -> 'networks' @> jsonb_build_array(${write.network}::text)
      )
      AND (
        "webhookCondition"."value" ->> 'accountScope' = 'all'
        OR "webhookCondition"."value" -> 'accounts' @> jsonb_build_array(
          jsonb_build_object('network', ${write.network}::text, 'adAccountId', ${write.adAccountKey}::text)
        )
      )
      AND (
        "webhookCondition"."value" ->> 'kindScope' = 'all'
        OR "webhookCondition"."value" -> 'kinds' @> jsonb_build_array(${write.kind}::text)
      )
    GROUP BY webhook."id"
    ORDER BY webhook."id"
  )`

/** Writes the outbox row of one transition; the unique (episode, transition) key makes a retry add nothing. */
async function recordTransition(
  write: AdsAttentionItemWrite & { reasonCode: string | null },
  item: { id: string; episodeId: string },
  transition: AdsAttentionTransition,
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .insert(adsAttentionEventModel)
    .values({
      workspaceId: write.workspaceId,
      attentionItemId: item.id,
      episodeId: item.episodeId,
      transition,
      network: write.network,
      adAccountKey: write.adAccountKey,
      subjectKey: write.subjectKey,
      kind: write.kind,
      itemRevision: write.revision,
      occurredAt: write.observedAt,
      reasonCode: write.reasonCode,
      source: write.source,
      suppressedByEpisodeId: buildSuppressingEpisode(write, transition),
      recipientWebhookIds: buildRecipientWebhookIds(write, transition),
    })
    .onConflictDoNothing({
      target: [
        adsAttentionEventModel.episodeId,
        adsAttentionEventModel.transition,
      ],
    })
}

/**
 * Takes `count` revisions from the account's counter (creating its row) and
 * returns the first; the caller holds the gate, so revisions follow the gate
 * order. Locks the `AdsAttentionAccount` row until the transaction ends.
 */
async function allocateRevisions(
  key: AdsAttentionAccountKey,
  count: number,
  tx: DatabaseClient,
): Promise<number> {
  const [account] = await tx
    .insert(adsAttentionAccountModel)
    .values({ ...key, revision: count })
    .onConflictDoUpdate({
      target: [
        adsAttentionAccountModel.workspaceId,
        adsAttentionAccountModel.network,
        adsAttentionAccountModel.adAccountKey,
      ],
      set: {
        revision: sql`${sql.raw(`"AdsAttentionAccount"."revision"`)} + ${count}`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ revision: adsAttentionAccountModel.revision })
  return (account?.revision ?? count) - count + 1
}

/**
 * A failing verdict: opens the item, reopens a resolved one with a new
 * episode (its `opened` outbox row in the same transaction), or refreshes an
 * open one whose reason changed. An open item with the same reason is not
 * written. True when it opened.
 */
async function observeFailing(
  write: AdsAttentionItemWrite & { reasonCode: string | null },
  tx: DatabaseClient,
): Promise<boolean> {
  const candidateEpisodeId = createId()
  const [writtenItem] = await tx
    .insert(adsAttentionItemModel)
    .values({
      workspaceId: write.workspaceId,
      network: write.network,
      adAccountKey: write.adAccountKey,
      subjectKey: write.subjectKey,
      kind: write.kind,
      state: "open",
      episodeId: candidateEpisodeId,
      revision: write.revision,
      reasonCode: write.reasonCode,
      openedAt: write.observedAt,
      lastObservedAt: write.observedAt,
    })
    .onConflictDoUpdate({
      target: buildItemSubjectColumns(),
      set: {
        state: "open",
        episodeId: sql`CASE WHEN ${buildStoredResolvedCondition()} THEN excluded."episodeId" ELSE "AdsAttentionItem"."episodeId" END`,
        openedAt: sql`CASE WHEN ${buildStoredResolvedCondition()} THEN excluded."openedAt" ELSE "AdsAttentionItem"."openedAt" END`,
        resolvedAt: sql`NULL`,
        revision: sql`excluded."revision"`,
        reasonCode: sql`excluded."reasonCode"`,
        lastObservedAt: sql`excluded."lastObservedAt"`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`${buildStoredResolvedCondition()} OR "AdsAttentionItem"."reasonCode" IS DISTINCT FROM excluded."reasonCode"`,
    })
    .returning({
      id: adsAttentionItemModel.id,
      episodeId: adsAttentionItemModel.episodeId,
    })
  // Only a fresh insert or a reopen carries the candidate episode.
  if (writtenItem?.episodeId !== candidateEpisodeId) {
    return false
  }
  await recordTransition(write, writtenItem, "opened", tx)
  return true
}

/** A healthy verdict: resolves an open item and writes its `resolved` outbox row (with the reason it ends). Nothing else changes. True when it resolved. */
async function observeHealthy(
  write: AdsAttentionItemWrite,
  tx: DatabaseClient,
): Promise<boolean> {
  const [resolvedItem] = await tx
    .update(adsAttentionItemModel)
    .set({
      state: "resolved",
      resolvedAt: write.observedAt,
      revision: write.revision,
      lastObservedAt: write.observedAt,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        buildItemSubjectCondition(write),
        eq(adsAttentionItemModel.state, "open"),
      ),
    )
    .returning({
      id: adsAttentionItemModel.id,
      episodeId: adsAttentionItemModel.episodeId,
      reasonCode: adsAttentionItemModel.reasonCode,
    })
  if (!resolvedItem) {
    return false
  }
  // The resolution keeps the reason it ends (the item's last failure reason).
  await recordTransition(
    { ...write, reasonCode: resolvedItem.reasonCode },
    resolvedItem,
    "resolved",
    tx,
  )
  return true
}

/** The open items of the account among `subjectKeys` (any kind), batched on the unique index. */
async function listOpenItems(
  key: AdsAttentionAccountKey,
  subjectKeys: readonly string[],
  tx: DatabaseClient,
) {
  const openItems: {
    subjectKey: string
    kind: AdsAttentionKind
    reasonCode: string | null
    revision: number
  }[] = []
  for (const keyBatch of splitIntoBatches(
    [...new Set(subjectKeys)],
    SUBJECT_LOOKUP_BATCH_SIZE,
  )) {
    const rows = await tx
      .select({
        subjectKey: adsAttentionItemModel.subjectKey,
        kind: adsAttentionItemModel.kind,
        reasonCode: adsAttentionItemModel.reasonCode,
        revision: adsAttentionItemModel.revision,
      })
      .from(adsAttentionItemModel)
      .where(
        and(
          buildAccountCondition(adsAttentionItemModel, key),
          inArray(adsAttentionItemModel.subjectKey, keyBatch),
          eq(adsAttentionItemModel.state, "open"),
        ),
      )
    openItems.push(...rows)
  }
  return openItems
}

/**
 * The account-level open items and the billing contributions of several
 * accounts of one workspace and network (discovery's batched read, under
 * their gates), by account key.
 */
async function listAccountAttention(
  input: {
    workspaceId: string
    network: AdsAttentionAccountKey["network"]
    adAccountKeys: readonly string[]
  },
  tx: DatabaseClient,
) {
  const openAccountItems: {
    adAccountKey: string
    subjectKey: string
    kind: AdsAttentionKind
    reasonCode: string | null
    revision: number
  }[] = []
  const contributions: {
    adAccountKey: string
    discoveryBillingVerdict: AdsAttentionVerdict
    discoveryBillingReasonCode: string | null
  }[] = []
  for (const keyBatch of splitIntoBatches(
    [...new Set(input.adAccountKeys)],
    SUBJECT_LOOKUP_BATCH_SIZE,
  )) {
    openAccountItems.push(
      ...(await tx
        .select({
          adAccountKey: adsAttentionItemModel.adAccountKey,
          subjectKey: adsAttentionItemModel.subjectKey,
          kind: adsAttentionItemModel.kind,
          reasonCode: adsAttentionItemModel.reasonCode,
          revision: adsAttentionItemModel.revision,
        })
        .from(adsAttentionItemModel)
        .where(
          and(
            eq(adsAttentionItemModel.workspaceId, input.workspaceId),
            eq(adsAttentionItemModel.network, input.network),
            inArray(adsAttentionItemModel.adAccountKey, keyBatch),
            eq(adsAttentionItemModel.subjectKey, ADS_ATTENTION_ACCOUNT_SUBJECT),
            eq(adsAttentionItemModel.state, "open"),
          ),
        )),
    )
    contributions.push(
      ...(await tx
        .select({
          adAccountKey: adsAttentionAccountModel.adAccountKey,
          discoveryBillingVerdict:
            adsAttentionAccountModel.discoveryBillingVerdict,
          discoveryBillingReasonCode:
            adsAttentionAccountModel.discoveryBillingReasonCode,
        })
        .from(adsAttentionAccountModel)
        .where(
          and(
            eq(adsAttentionAccountModel.workspaceId, input.workspaceId),
            eq(adsAttentionAccountModel.network, input.network),
            inArray(adsAttentionAccountModel.adAccountKey, keyBatch),
          ),
        )),
    )
  }
  return { openAccountItems, contributions }
}

/** Subject and kind pairs of the account among `subjectKeys` that have a change waiting. */
async function listPendingChangeSubjects(
  key: AdsAttentionAccountKey,
  subjectKeys: readonly string[],
  tx: DatabaseClient,
) {
  const pendingSubjects: { subjectKey: string; kind: AdsAttentionKind }[] = []
  for (const keyBatch of splitIntoBatches(
    [...new Set(subjectKeys)],
    SUBJECT_LOOKUP_BATCH_SIZE,
  )) {
    const rows = await tx
      .selectDistinct({
        subjectKey: adsAttentionChangeModel.subjectKey,
        kind: adsAttentionChangeModel.kind,
      })
      .from(adsAttentionChangeModel)
      .where(
        and(
          buildAccountCondition(adsAttentionChangeModel, key),
          inArray(adsAttentionChangeModel.subjectKey, keyBatch),
        ),
      )
    pendingSubjects.push(...rows)
  }
  return pendingSubjects
}

async function insertChanges(
  key: AdsAttentionAccountKey,
  changes: readonly AdsAttentionChangeWrite[],
  tx: DatabaseClient,
): Promise<void> {
  for (const batch of splitIntoBatches(changes, CHANGE_INSERT_BATCH_SIZE)) {
    await tx
      .insert(adsAttentionChangeModel)
      .values(batch.map((change) => ({ ...key, ...change })))
  }
}

/** The account's oldest `limit` waiting changes, locked, in revision order. */
async function takeChanges(
  key: AdsAttentionAccountKey,
  limit: number,
  tx: DatabaseClient,
) {
  return await tx
    .select({
      id: adsAttentionChangeModel.id,
      subjectKey: adsAttentionChangeModel.subjectKey,
      kind: adsAttentionChangeModel.kind,
      verdict: adsAttentionChangeModel.verdict,
      reasonCode: adsAttentionChangeModel.reasonCode,
      revision: adsAttentionChangeModel.revision,
      observedAt: adsAttentionChangeModel.observedAt,
    })
    .from(adsAttentionChangeModel)
    .where(buildAccountCondition(adsAttentionChangeModel, key))
    .orderBy(adsAttentionChangeModel.revision)
    .limit(limit)
    .for("update")
}

async function deleteChanges(
  ids: readonly string[],
  tx: DatabaseClient,
): Promise<void> {
  if (ids.length === 0) {
    return
  }
  await tx
    .delete(adsAttentionChangeModel)
    .where(inArray(adsAttentionChangeModel.id, [...ids]))
}

/**
 * What the account's stored, live ads say about billing right after a pass
 * was written (in its transaction): an ad waiting for billing (seen now, or
 * missed but not confirmed absent: a missing ad keeps its last evidence until
 * a tombstone), and an ad of a status the rules do not know (a coverage gap).
 * Null when the network has no ad billing signal (`AD_BILLING_STATUSES`).
 * Each check is a probe of its partial index (`AdvertisingAd_*_billing_*_idx`,
 * defined with the same condition text), so the usual healthy answer reads
 * no ad row.
 */
async function findAdBillingCoverage(
  input: { advertisingAccountId: string; network: AdvertisingNetwork },
  tx: DatabaseClient,
): Promise<{ hasHeldAd: boolean; hasUnknownAd: boolean } | null> {
  const statuses = AD_BILLING_STATUSES[input.network]
  if (!statuses) {
    return null
  }
  const result = await tx.execute<{
    hasHeldAd: boolean
    hasUnknownAd: boolean
  }>(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM ${advertisingAdModel}
        WHERE "advertisingAccountId" = ${input.advertisingAccountId}
          AND ${sql.raw(buildAdBillingHoldCondition(input.network, statuses))}
      ) AS "hasHeldAd",
      EXISTS (
        SELECT 1 FROM ${advertisingAdModel}
        WHERE "advertisingAccountId" = ${input.advertisingAccountId}
          AND ${sql.raw(buildAdBillingUnknownCondition(input.network, statuses))}
      ) AS "hasUnknownAd"
  `)
  const [row] = result.rows
  return {
    hasHeldAd: row?.hasHeldAd === true,
    hasUnknownAd: row?.hasUnknownAd === true,
  }
}

/** True when the account has a change waiting (read under its gate). */
async function hasPendingChanges(
  key: AdsAttentionAccountKey,
  tx: DatabaseClient,
): Promise<boolean> {
  const [change] = await tx
    .select({ id: adsAttentionChangeModel.id })
    .from(adsAttentionChangeModel)
    .where(buildAccountCondition(adsAttentionChangeModel, key))
    .limit(1)
  return change !== undefined
}

/**
 * Records that a pass read the account and stored it (under its gate, in the
 * settlement): takes a revision from the account's counter as
 * `lastReadRevision`, so recovery is judged by revision, never by clocks.
 */
async function recordAccountRead(
  key: AdsAttentionAccountKey,
  tx: DatabaseClient,
): Promise<void> {
  const revision = await allocateRevisions(key, 1, tx)
  await tx
    .update(adsAttentionAccountModel)
    .set({ lastReadRevision: revision, updatedAt: sql`now()` })
    .where(
      and(
        eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
        eq(adsAttentionAccountModel.network, key.network),
        eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
      ),
    )
}

/**
 * Stores one writer's billing contribution (discovery or the inventory run;
 * neither touches the other's) and returns both, for the aggregate.
 */
async function recordBillingContribution(
  input: AdsAttentionAccountKey & {
    source: AdsAttentionBillingSource
    verdict: AdsAttentionVerdict
    reasonCode: string | null
  },
  tx: DatabaseClient,
) {
  const { source, verdict, reasonCode, ...key } = input
  const contribution =
    source === "discovery"
      ? {
          discoveryBillingVerdict: verdict,
          discoveryBillingReasonCode: reasonCode,
        }
      : {
          inventoryBillingVerdict: verdict,
          inventoryBillingReasonCode: reasonCode,
        }
  const [account] = await tx
    .insert(adsAttentionAccountModel)
    .values({ ...key, ...contribution })
    .onConflictDoUpdate({
      target: [
        adsAttentionAccountModel.workspaceId,
        adsAttentionAccountModel.network,
        adsAttentionAccountModel.adAccountKey,
      ],
      set: { ...contribution, updatedAt: sql`now()` },
    })
    .returning({
      discoveryBillingVerdict: adsAttentionAccountModel.discoveryBillingVerdict,
      discoveryBillingReasonCode:
        adsAttentionAccountModel.discoveryBillingReasonCode,
      inventoryBillingVerdict: adsAttentionAccountModel.inventoryBillingVerdict,
      inventoryBillingReasonCode:
        adsAttentionAccountModel.inventoryBillingReasonCode,
    })
  if (!account) {
    throw new Error("Ads attention account row was not written")
  }
  return account
}

/**
 * Marks health work due at `dueAt` for the accounts (creating their rows): an
 * earlier mark is kept. Call it in the transaction of the change that can
 * alter the accounts' sync health, under their gates.
 */
async function markHealthCheckDue(
  keys: readonly AdsAttentionAccountKey[],
  dueAt: Date,
  tx: DatabaseClient,
): Promise<void> {
  // One row per account, in one order: an upsert may not touch the same row twice in a statement.
  const uniqueKeys = [
    ...new Map(
      keys.map((key) => [
        `${key.workspaceId}:${key.network}:${key.adAccountKey}`,
        key,
      ]),
    ).entries(),
  ]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, key]) => key)
  for (const batch of splitIntoBatches(uniqueKeys, CHANGE_INSERT_BATCH_SIZE)) {
    await tx
      .insert(adsAttentionAccountModel)
      .values(batch.map((key) => ({ ...key, healthCheckDueAt: dueAt })))
      .onConflictDoUpdate({
        target: [
          adsAttentionAccountModel.workspaceId,
          adsAttentionAccountModel.network,
          adsAttentionAccountModel.adAccountKey,
        ],
        set: {
          healthCheckDueAt: sql`LEAST(${sql.raw(`"AdsAttentionAccount"."healthCheckDueAt"`)}, excluded."healthCheckDueAt")`,
          updatedAt: sql`now()`,
        },
      })
  }
}

/** The health scanner's due scan: oldest due first, no lock (each account is rechecked under its gate). */
async function listDueHealthChecks(
  input: { now: Date; limit: number },
  tx: DatabaseClient = db,
): Promise<AdsAttentionAccountKey[]> {
  return await tx
    .select({
      workspaceId: adsAttentionAccountModel.workspaceId,
      network: adsAttentionAccountModel.network,
      adAccountKey: adsAttentionAccountModel.adAccountKey,
    })
    .from(adsAttentionAccountModel)
    .where(
      and(
        sql`${adsAttentionAccountModel.healthCheckDueAt} <= ${input.now}`,
        // A workspace being purged is skipped (its purge removes these rows); the check itself
        // still holds the purge fence, this only keeps the scan from picking it up.
        sql`NOT EXISTS (SELECT 1 FROM ${workspaceModel} WHERE ${workspaceModel.id} = ${adsAttentionAccountModel.workspaceId} AND ${workspaceModel.purgeStartedAt} IS NOT NULL)`,
      ),
    )
    .orderBy(
      adsAttentionAccountModel.healthCheckDueAt,
      adsAttentionAccountModel.id,
    )
    .limit(input.limit)
}

/**
 * The sync health of an account by its natural key (under its gate), or null
 * when the inventory has no such account. One row: the account, its inventory
 * sync state and two aggregates of its access paths.
 */
async function findAccountSyncHealth(
  key: AdsAttentionAccountKey,
  tx: DatabaseClient,
): Promise<AdsAttentionAccountSyncHealth | null> {
  const [row] = await tx
    .select({
      lifecycle: advertisingAccountModel.lifecycle,
      tombstonedAt: advertisingAccountModel.tombstonedAt,
      activeAccessCount: sql<number>`(SELECT count(*) FROM ${advertisingAccountAccessModel} WHERE ${advertisingAccountAccessModel.advertisingAccountId} = ${advertisingAccountModel.id} AND ${advertisingAccountAccessModel.status} = 'active')::int`,
      activeAuthorizations: sql<
        { kind: AdvertisingAuthorizationKind; id: string }[]
      >`(SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', p."authorizationKind", 'id', p."authorizationId")), '[]'::jsonb) FROM (SELECT ${advertisingAccountAccessModel.authorizationKind} AS "authorizationKind", ${advertisingAccountAccessModel.authorizationId} AS "authorizationId" FROM ${advertisingAccountAccessModel} WHERE ${advertisingAccountAccessModel.advertisingAccountId} = ${advertisingAccountModel.id} AND ${advertisingAccountAccessModel.status} = 'active' ORDER BY ${advertisingAccountAccessModel.id} LIMIT ${ACTIVE_AUTHORIZATION_LIMIT}) AS p)`,
      hasReconnectRequiredAccess: sql<boolean>`EXISTS (SELECT 1 FROM ${advertisingAccountAccessModel} WHERE ${advertisingAccountAccessModel.advertisingAccountId} = ${advertisingAccountModel.id} AND ${advertisingAccountAccessModel.status} = 'lost' AND ${advertisingAccountAccessModel.lastErrorCategory} = 'reconnectRequired')`,
      syncStateId: advertisingSyncStateModel.id,
      status: advertisingSyncStateModel.status,
      lastHeartbeatAt: advertisingSyncStateModel.lastHeartbeatAt,
      queuedSince: advertisingSyncStateModel.queuedSince,
      nextSyncAt: advertisingSyncStateModel.nextSyncAt,
      cadenceMinutes: advertisingSyncStateModel.cadenceMinutes,
      failingSince: advertisingSyncStateModel.failingSince,
      failureReasonCode: advertisingSyncStateModel.failureReasonCode,
      lastErrorCategory: advertisingSyncStateModel.lastErrorCategory,
      lastReadRevision: sql<number>`COALESCE((SELECT ${adsAttentionAccountModel.lastReadRevision} FROM ${adsAttentionAccountModel} WHERE ${adsAttentionAccountModel.workspaceId} = ${key.workspaceId} AND ${adsAttentionAccountModel.network} = ${key.network} AND ${adsAttentionAccountModel.adAccountKey} = ${key.adAccountKey}), 0)::bigint`,
    })
    .from(advertisingAccountModel)
    .leftJoin(
      advertisingSyncStateModel,
      and(
        eq(
          advertisingSyncStateModel.advertisingAccountId,
          advertisingAccountModel.id,
        ),
        eq(advertisingSyncStateModel.kind, "inventory"),
      ),
    )
    .where(
      and(
        eq(advertisingAccountModel.workspaceId, key.workspaceId),
        eq(advertisingAccountModel.network, key.network),
        eq(advertisingAccountModel.accountKey, key.adAccountKey),
      ),
    )
  if (!row) {
    return null
  }
  return {
    lifecycle: row.lifecycle,
    isTombstoned: row.tombstonedAt !== null,
    activeAccessCount: row.activeAccessCount,
    activeAuthorizations: row.activeAuthorizations,
    hasReconnectRequiredAccess: row.hasReconnectRequiredAccess,
    lastReadRevision: Number(row.lastReadRevision),
    syncState:
      row.syncStateId === null || row.status === null
        ? null
        : {
            status: row.status,
            lastHeartbeatAt: row.lastHeartbeatAt,
            queuedSince: row.queuedSince,
            nextSyncAt: row.nextSyncAt,
            cadenceMinutes: row.cadenceMinutes,
            failingSince: row.failingSince,
            failureReasonCode: row.failureReasonCode,
            lastErrorCategory: row.lastErrorCategory,
          },
  }
}

/** The account's health due time, locked (under the gate), or undefined when it has no row. */
async function lockHealthCheckDueAt(
  key: AdsAttentionAccountKey,
  tx: DatabaseClient,
): Promise<Date | null | undefined> {
  const [account] = await tx
    .select({ healthCheckDueAt: adsAttentionAccountModel.healthCheckDueAt })
    .from(adsAttentionAccountModel)
    .where(
      and(
        eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
        eq(adsAttentionAccountModel.network, key.network),
        eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
      ),
    )
    .for("update")
  return account ? account.healthCheckDueAt : undefined
}

/** Sets the next health check (the earliest deadline the scanner found), or null for none. */
async function setHealthCheckDueAt(
  key: AdsAttentionAccountKey,
  dueAt: Date | null,
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .update(adsAttentionAccountModel)
    .set({ healthCheckDueAt: dueAt, updatedAt: sql`now()` })
    .where(
      and(
        eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
        eq(adsAttentionAccountModel.network, key.network),
        eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
      ),
    )
}

/**
 * Moves a due health check to `dueAt` when it is still due (a busy gate or a
 * failed check is retried later instead of blocking the head of the due
 * scan). One statement on one row that skips a locked row, so it needs no
 * gate and never waits; a writer that marks the row due meanwhile delays its
 * check by at most the deferral.
 */
async function deferHealthCheck(
  key: AdsAttentionAccountKey & { now: Date; dueAt: Date },
  tx: DatabaseClient = db,
): Promise<void> {
  // Never waits: a row a writer holds is skipped (that writer is the account's work right now).
  await tx.execute(sql`
    UPDATE ${adsAttentionAccountModel} SET "healthCheckDueAt" = ${key.dueAt}
    WHERE "id" IN (
      SELECT "id" FROM ${adsAttentionAccountModel}
      WHERE "workspaceId" = ${key.workspaceId} AND "network" = ${key.network}
        AND "adAccountKey" = ${key.adAccountKey} AND "healthCheckDueAt" <= ${key.now}
      FOR UPDATE SKIP LOCKED
    )
  `)
}

/**
 * One slice of draining an account that is being deleted (under its gate):
 * its waiting changes go first (so none can reopen an item afterwards), then
 * its open items are resolved with their outbox rows, `limit` each per call.
 * The billing contributions go back to unknown; the row and its revision
 * counter stay, so a later item of the same key keeps increasing revisions.
 * True when nothing is left to drain.
 */
async function drainAccountSlice(
  input: AdsAttentionAccountKey & { limit: number; now: Date },
  tx: DatabaseClient,
): Promise<boolean> {
  const { limit, now, ...key } = input
  const pendingChanges = await tx
    .select({ id: adsAttentionChangeModel.id })
    .from(adsAttentionChangeModel)
    .where(buildAccountCondition(adsAttentionChangeModel, key))
    .limit(limit)
    .for("update")
  await deleteChanges(
    pendingChanges.map((change) => change.id),
    tx,
  )
  if (pendingChanges.length === limit) {
    return false
  }
  const openItems = await tx
    .select({
      id: adsAttentionItemModel.id,
      subjectKey: adsAttentionItemModel.subjectKey,
      kind: adsAttentionItemModel.kind,
    })
    .from(adsAttentionItemModel)
    .where(
      and(
        buildAccountCondition(adsAttentionItemModel, key),
        eq(adsAttentionItemModel.state, "open"),
      ),
    )
    .orderBy(adsAttentionItemModel.id)
    .limit(limit)
    .for("update")
  if (openItems.length > 0) {
    const firstRevision = await allocateRevisions(key, openItems.length, tx)
    for (const [index, item] of openItems.entries()) {
      await observeHealthy(
        {
          ...key,
          subjectKey: item.subjectKey,
          kind: item.kind,
          revision: firstRevision + index,
          observedAt: now,
          source: "deletion",
        },
        tx,
      )
    }
  }
  if (openItems.length === limit) {
    return false
  }
  await tx
    .update(adsAttentionAccountModel)
    .set({
      discoveryBillingVerdict: "unknown",
      discoveryBillingReasonCode: null,
      inventoryBillingVerdict: "unknown",
      inventoryBillingReasonCode: null,
      healthCheckDueAt: null,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
        eq(adsAttentionAccountModel.network, key.network),
        eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
      ),
    )
  return true
}

/**
 * Deletes up to `limit` items resolved before `cutoff` (oldest first). No
 * gate: a resolved row carries no state a writer needs (a writer that finds
 * it gone opens a new episode, the same as reopening it), and a row a writer
 * holds is skipped.
 */
async function deleteResolvedBefore(
  cutoff: Date,
  limit: number,
  tx: DatabaseClient = db,
): Promise<number> {
  const result = await tx.execute<Record<string, unknown>>(sql`
    DELETE FROM ${adsAttentionItemModel}
    WHERE "id" IN (
      SELECT "id" FROM ${adsAttentionItemModel}
      WHERE "state" = 'resolved' AND "resolvedAt" < ${cutoff}
      ORDER BY "resolvedAt", "id"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
  `)
  return result.rowCount ?? 0
}

/**
 * The hourly numbers an operator watches: open items, waiting inventory
 * changes and the age of the oldest, accounts whose health check is due,
 * undispatched outbox rows and the age of the oldest, and summary windows
 * still unsealed 2 minutes past their end. Open items and due checks count over their
 * partial indexes; the change table is drained continuously (small).
 */
async function getMetrics(
  now: Date,
  tx: DatabaseClient = db,
): Promise<{
  openItems: number
  pendingChanges: number
  oldestPendingChangeAgeSeconds: number | null
  dueHealthChecks: number
  undispatchedEvents: number
  oldestUndispatchedEventAgeSeconds: number | null
  overdueSummaryWindows: number
}> {
  const result = await tx.execute<{
    openItems: number
    pendingChanges: number
    oldestPendingChangeAgeSeconds: number | null
    dueHealthChecks: number
    undispatchedEvents: number
    oldestUndispatchedEventAgeSeconds: number | null
    overdueSummaryWindows: number
  }>(sql`
    SELECT
      (SELECT count(*)::int FROM ${adsAttentionItemModel} WHERE "state" = 'open') AS "openItems",
      changes."pendingChanges",
      changes."oldestPendingChangeAgeSeconds",
      (SELECT count(*)::int FROM ${adsAttentionAccountModel} WHERE "healthCheckDueAt" IS NOT NULL AND "healthCheckDueAt" <= ${now}) AS "dueHealthChecks",
      (SELECT count(*)::int FROM ${adsAttentionEventModel} WHERE "dispatchedAt" IS NULL) AS "undispatchedEvents",
      (SELECT floor(extract(epoch FROM (${now}::timestamptz - min("createdAt"))))::int FROM ${adsAttentionEventModel} WHERE "dispatchedAt" IS NULL) AS "oldestUndispatchedEventAgeSeconds",
      (SELECT count(*)::int FROM ${adsAttentionWebhookSummaryModel} WHERE "sealedAt" IS NULL AND "windowEnd" <= ${now}::timestamptz - interval '2 minutes') AS "overdueSummaryWindows"
    FROM (
      SELECT count(*)::int AS "pendingChanges",
        floor(extract(epoch FROM (${now}::timestamptz - min("createdAt"))))::int AS "oldestPendingChangeAgeSeconds"
      FROM ${adsAttentionChangeModel}
    ) AS changes
  `)
  const [row] = result.rows
  return (
    row ?? {
      openItems: 0,
      pendingChanges: 0,
      oldestPendingChangeAgeSeconds: null,
      dueHealthChecks: 0,
      undispatchedEvents: 0,
      oldestUndispatchedEventAgeSeconds: null,
      overdueSummaryWindows: 0,
    }
  )
}

/**
 * Deletes up to `limit` outbox rows dispatched before `cutoff` (oldest
 * first). An undispatched row is never deleted, however old: a long
 * dispatcher outage delays events, it does not lose them.
 */
async function deleteDispatchedEventsBefore(
  cutoff: Date,
  limit: number,
  tx: DatabaseClient = db,
): Promise<number> {
  const result = await tx.execute<Record<string, unknown>>(sql`
    DELETE FROM ${adsAttentionEventModel}
    WHERE "id" IN (
      SELECT "id" FROM ${adsAttentionEventModel}
      WHERE "dispatchedAt" IS NOT NULL AND "dispatchedAt" < ${cutoff}
      ORDER BY "dispatchedAt", "id"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
  `)
  return result.rowCount ?? 0
}

export const adsAttentionRepository = {
  allocateRevisions,
  observeFailing,
  observeHealthy,
  listOpenItems,
  listAccountAttention,
  listPendingChangeSubjects,
  insertChanges,
  takeChanges,
  deleteChanges,
  hasPendingChanges,
  recordAccountRead,
  findAdBillingCoverage,
  recordBillingContribution,
  markHealthCheckDue,
  listDueHealthChecks,
  findAccountSyncHealth,
  lockHealthCheckDueAt,
  setHealthCheckDueAt,
  deferHealthCheck,
  drainAccountSlice,
  deleteResolvedBefore,
  deleteDispatchedEventsBefore,
  getMetrics,
}

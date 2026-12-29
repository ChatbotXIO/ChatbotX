import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  isLockTimeoutError,
  notInArray,
  sql,
} from "../../client"
import {
  type AdvertisingAccountLifecycle,
  type AdvertisingAuthorizationKind,
  type AdvertisingEntityStatus,
  type AdvertisingNetwork,
  type AdvertisingSyncErrorCategory,
  type AdvertisingSyncKind,
  type CredentialType,
  ROOT_TENANT_ID,
} from "../../partials"
import {
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingAuthorizationDiscoveryModel,
  advertisingCampaignModel,
  advertisingSyncStateModel,
} from "../../schema"
import { setLocalLockTimeout } from "../../statement-timeout"
import { adsAttentionGateRepository } from "../ads-attention/gate"
import { splitIntoBatches } from "./split-into-batches"

/** Rows per statement; the widest table binds about 30 values a row, far under the 65,535 parameter limit. */
export const INVENTORY_UPSERT_BATCH_SIZE = 300
/** Accounts one report-usage stamp touches at most (a hint for the planner, not a full sweep). */
const REPORT_STAMP_BATCH_SIZE = 200
/** How long a stamp waits for an account a writer holds before skipping it. */
const REPORT_STAMP_LOCK_TIMEOUT = "2s"
/** The tombstone rule: a second complete pass that misses an object must come this long after the first. */
export const TOMBSTONE_MIN_GAP_MS = 24 * 60 * 60 * 1000

export type InventoryEntityRow = {
  key: string
  name: string | null
  configuredStatus: string | null
  effectiveStatus: string | null
  status: AdvertisingEntityStatus
  providerStatus: string | null
  statusReasons: string[]
  reviewStatus: string | null
  dailyBudget: string | null
  lifetimeBudget: string | null
  spendCap: string | null
  budgetCurrency: string | null
  startAt: Date | null
  endAt: Date | null
}
export type InventoryCampaignRow = InventoryEntityRow & {
  objective: string | null
  /** Meta: the campaign's bid strategy (set with campaign budget optimization). */
  bidStrategy: string | null
  /** Google: id of the campaign budget, shared by every campaign that names it. */
  budgetKey: string | null
  /** Google: the budget is explicitly shared. Null = the network did not say. */
  isBudgetShared: boolean | null
  /** Google: campaigns actively using the budget. */
  budgetReferenceCount: number | null
}
export type InventoryAdSetRow = InventoryEntityRow & {
  campaignKey: string
  /** Meta: the ad set's bid strategy. */
  bidStrategy: string | null
  /** Meta: bid cap or target cost in the account currency (decimal, major units). */
  bidAmount: string | null
}
export type InventoryAdRow = InventoryEntityRow & {
  campaignKey: string
  adSetKey: string
  creativeKey: string | null
  aliasKeys: string[]
}

/**
 * The fields of a level a network's reader does not read at all (it cannot say
 * "empty", it does not know). A pass leaves them as stored instead of writing
 * the NULL its row builder fills in, so a value a mutation result stored stays.
 * A mutation may write a field only once the network's reader reads it (the PR
 * that adds the write adds the read): the row's single `observedAt` moves with
 * every pass, so a result for a field no pass reads could be refused as older.
 */
export type InventoryUnreadFields = {
  campaign: readonly ("spendCap" | "startAt" | "endAt" | "bidStrategy")[]
  adSet: readonly (
    | "spendCap"
    | "startAt"
    | "endAt"
    | "bidStrategy"
    | "bidAmount"
  )[]
}

export type AccountUpsert = {
  accountKey: string
  name: string | null
  currency: string | null
  timezone: string | null
  status: AdvertisingEntityStatus
  providerStatus: string | null
  lifecycle: AdvertisingAccountLifecycle
}

export type AccountAccessUpsert = {
  accountKey: string
  authorizationKind: AdvertisingAuthorizationKind
  authorizationId: string
  loginCustomerId: string | null
}

export const advertisingInventoryRepository = {
  /**
   * Upserts the accounts a discovery pass saw (seen now, generation stamped).
   * An account a listing no longer shows is never marked deleted: losing sight
   * of it only ends its access paths (`accessLost`); deleting needs independent
   * evidence, which the networks do not give us in this PR.
   */
  async upsertSeenAccounts(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      generation: number
      now: Date
      /** The effective credential the workspace read the network with. */
      credentialId: string
      accounts: readonly AccountUpsert[]
    },
    tx: DatabaseClient = db,
  ) {
    const upsertedAccounts: { id: string; accountKey: string }[] = []
    for (const batch of splitIntoBatches(
      input.accounts,
      INVENTORY_UPSERT_BATCH_SIZE,
    )) {
      const rows = await tx
        .insert(advertisingAccountModel)
        .values(
          batch.map((account) => ({
            ...account,
            workspaceId: input.workspaceId,
            network: input.network,
            credentialId: input.credentialId,
            lastSeenAt: input.now,
            lastSeenGeneration: input.generation,
          })),
        )
        .onConflictDoUpdate({
          target: [
            advertisingAccountModel.workspaceId,
            advertisingAccountModel.network,
            advertisingAccountModel.accountKey,
          ],
          set: {
            name: sql`excluded."name"`,
            currency: sql`excluded."currency"`,
            timezone: sql`excluded."timezone"`,
            status: sql`excluded."status"`,
            providerStatus: sql`excluded."providerStatus"`,
            lifecycle: sql`excluded."lifecycle"`,
            credentialId: input.credentialId,
            lastSeenAt: input.now,
            lastSeenGeneration: input.generation,
            tombstonedAt: null,
            updatedAt: input.now,
          },
        })
        .returning({
          id: advertisingAccountModel.id,
          accountKey: advertisingAccountModel.accountKey,
        })
      upsertedAccounts.push(...rows)
    }
    return upsertedAccounts
  },

  /** Access paths seen by a pass are `active`, stamped with its generation (`markUnseenAccessLost` ends the rest afterwards). */
  async syncAccessPaths(
    input: {
      workspaceId: string
      generation: number
      now: Date
      accessByAccountId: ReadonlyMap<string, readonly AccountAccessUpsert[]>
    },
    tx: DatabaseClient = db,
  ) {
    const accessRows = [...input.accessByAccountId.entries()].flatMap(
      ([advertisingAccountId, paths]) =>
        paths.map((path) => ({
          workspaceId: input.workspaceId,
          advertisingAccountId,
          authorizationKind: path.authorizationKind,
          authorizationId: path.authorizationId,
          loginCustomerId: path.loginCustomerId,
          status: "active" as const,
          lastVerifiedAt: input.now,
          lastSeenGeneration: input.generation,
          lastErrorCategory: null,
        })),
    )
    for (const batch of splitIntoBatches(
      accessRows,
      INVENTORY_UPSERT_BATCH_SIZE,
    )) {
      await tx
        .insert(advertisingAccountAccessModel)
        .values(batch)
        .onConflictDoUpdate({
          target: [
            advertisingAccountAccessModel.advertisingAccountId,
            advertisingAccountAccessModel.authorizationKind,
            advertisingAccountAccessModel.authorizationId,
          ],
          set: {
            loginCustomerId: sql`excluded."loginCustomerId"`,
            status: "active",
            lastVerifiedAt: input.now,
            lastSeenGeneration: input.generation,
            lastErrorCategory: null,
            updatedAt: input.now,
          },
        })
    }
  },

  /**
   * After every seen path was stamped: the paths of these accounts that an
   * authorization read successfully this pass did NOT list are `lost` (the
   * account may still exist). One slice of accounts per call, so a discovery
   * holds a bounded number of account gates per transaction.
   */
  async markUnseenAccessLost(
    input: {
      workspaceId: string
      generation: number
      now: Date
      advertisingAccountIds: readonly string[]
      /** Authorizations that were read successfully this pass. */
      verifiedAuthorizations: readonly {
        kind: AdvertisingAuthorizationKind
        id: string
      }[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.advertisingAccountIds.length === 0) {
      return
    }
    for (const authorization of input.verifiedAuthorizations) {
      await tx
        .update(advertisingAccountAccessModel)
        .set({ status: "lost", updatedAt: input.now })
        .where(
          and(
            eq(advertisingAccountAccessModel.workspaceId, input.workspaceId),
            inArray(advertisingAccountAccessModel.advertisingAccountId, [
              ...input.advertisingAccountIds,
            ]),
            eq(
              advertisingAccountAccessModel.authorizationKind,
              authorization.kind,
            ),
            eq(advertisingAccountAccessModel.authorizationId, authorization.id),
            sql`${advertisingAccountAccessModel.lastSeenGeneration} < ${input.generation}`,
            eq(advertisingAccountAccessModel.status, "active"),
          ),
        )
    }
  },

  /** Every access path of an authorization to these accounts is `lost` (its token is dead): never a deletion of the accounts. One slice of accounts per call. */
  async markAuthorizationLost(
    input: {
      workspaceId: string
      kind: AdvertisingAuthorizationKind
      id: string
      errorCategory: AdvertisingSyncErrorCategory
      now: Date
      advertisingAccountIds: readonly string[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.advertisingAccountIds.length === 0) {
      return
    }
    await tx
      .update(advertisingAccountAccessModel)
      .set({
        status: "lost",
        lastErrorCategory: input.errorCategory,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(advertisingAccountAccessModel.workspaceId, input.workspaceId),
          inArray(advertisingAccountAccessModel.advertisingAccountId, [
            ...input.advertisingAccountIds,
          ]),
          eq(advertisingAccountAccessModel.authorizationKind, input.kind),
          eq(advertisingAccountAccessModel.authorizationId, input.id),
        ),
      )
  },

  /** Of these accounts, ones with no active access path (and not deleted) are `accessLost`; ones with a path again return to `active`. One slice per call. */
  async reconcileAccessLifecycle(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      now: Date
      advertisingAccountIds: readonly string[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.advertisingAccountIds.length === 0) {
      return
    }
    const hasActiveAccessCondition = sql`EXISTS (SELECT 1 FROM ${advertisingAccountAccessModel} a WHERE a."advertisingAccountId" = ${advertisingAccountModel.id} AND a."status" = 'active')`
    const networkAccountsCondition = and(
      eq(advertisingAccountModel.workspaceId, input.workspaceId),
      eq(advertisingAccountModel.network, input.network),
      inArray(advertisingAccountModel.id, [...input.advertisingAccountIds]),
    )
    await tx
      .update(advertisingAccountModel)
      .set({ lifecycle: "accessLost", updatedAt: input.now })
      .where(
        and(
          networkAccountsCondition,
          inArray(advertisingAccountModel.lifecycle, ["active", "notSelected"]),
          sql`NOT ${hasActiveAccessCondition}`,
          sql`EXISTS (SELECT 1 FROM ${advertisingAccountAccessModel} a WHERE a."advertisingAccountId" = ${advertisingAccountModel.id})`,
        ),
      )
    await tx
      .update(advertisingAccountModel)
      .set({ lifecycle: "active", updatedAt: input.now })
      .where(
        and(
          networkAccountsCondition,
          eq(advertisingAccountModel.lifecycle, "accessLost"),
          hasActiveAccessCondition,
        ),
      )
  },

  async listAccounts(
    input: { workspaceId: string; includeDeleted?: boolean },
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select()
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          input.includeDeleted
            ? undefined
            : sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
        ),
      )
      .orderBy(asc(advertisingAccountModel.id))
  },

  /**
   * The accounts the health read shows: per network at most `perNetworkLimit`
   * (active ones first, then lost access, then the rest; recently used first
   * in each), with whether the network has more. Read once a few seconds per
   * workspace (the service coalesces it), never the whole list of a large one.
   */
  async listAccountsForHealth(
    input: { workspaceId: string; perNetworkLimit: number },
    tx: DatabaseClient = db,
  ) {
    const ranked = tx
      .select({
        id: advertisingAccountModel.id,
        network: advertisingAccountModel.network,
        accountKey: advertisingAccountModel.accountKey,
        name: advertisingAccountModel.name,
        lifecycle: advertisingAccountModel.lifecycle,
        status: advertisingAccountModel.status,
        rank: sql<number>`row_number() OVER (PARTITION BY ${advertisingAccountModel.network} ORDER BY CASE ${advertisingAccountModel.lifecycle} WHEN 'active' THEN 0 WHEN 'accessLost' THEN 1 ELSE 2 END, ${advertisingAccountModel.lastReportRequestedAt} DESC NULLS LAST, ${advertisingAccountModel.id})`.as(
          "rank",
        ),
        networkCount:
          sql<number>`count(*) OVER (PARTITION BY ${advertisingAccountModel.network})`.as(
            "networkCount",
          ),
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
        ),
      )
      .as("ranked")
    const rows = await tx
      .select()
      .from(ranked)
      .where(sql`${ranked.rank} <= ${input.perNetworkLimit}`)
      .orderBy(ranked.network, ranked.rank)
    return rows.map(({ rank: _rank, networkCount, ...account }) => ({
      ...account,
      hasMoreInNetwork: Number(networkCount) > input.perNetworkLimit,
    }))
  },

  /**
   * One page of a network's accounts for the health read, in id order (stable
   * while accounts change, unlike the overview's order): `limit + 1` rows are
   * read so the caller knows whether another page follows `afterId`.
   */
  async listAccountsForHealthPage(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      afterId: string | null
      limit: number
    },
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select({
        id: advertisingAccountModel.id,
        network: advertisingAccountModel.network,
        accountKey: advertisingAccountModel.accountKey,
        name: advertisingAccountModel.name,
        lifecycle: advertisingAccountModel.lifecycle,
        status: advertisingAccountModel.status,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network),
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
          input.afterId === null
            ? undefined
            : gt(advertisingAccountModel.id, input.afterId),
        ),
      )
      .orderBy(asc(advertisingAccountModel.id))
      .limit(input.limit + 1)
  },

  /**
   * The name our synced copy holds now for objects named by their network,
   * level and key, with their ad account's currency (one query per level, at
   * most the keys given). Keyed `network:level:key`; an object we do not hold
   * is absent.
   */
  async findObjectLabels(
    input: {
      workspaceId: string
      objects: readonly {
        network: AdvertisingNetwork
        level: "campaign" | "adSet" | "ad"
        key: string
      }[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, { name: string | null; currency: string | null }>> {
    const labels = new Map<
      string,
      { name: string | null; currency: string | null }
    >()
    const targets = {
      campaign: {
        table: advertisingCampaignModel,
        keyColumn: advertisingCampaignModel.campaignKey,
      },
      adSet: {
        table: advertisingAdSetModel,
        keyColumn: advertisingAdSetModel.adSetKey,
      },
      ad: { table: advertisingAdModel, keyColumn: advertisingAdModel.adKey },
    } as const
    for (const level of ["campaign", "adSet", "ad"] as const) {
      const keys = [
        ...new Set(
          input.objects
            .filter((object) => object.level === level)
            .map((object) => object.key),
        ),
      ]
      if (keys.length === 0) {
        continue
      }
      const { table, keyColumn } = targets[level]
      const rows = await tx
        .select({
          network: advertisingAccountModel.network,
          key: keyColumn,
          name: table.name,
          currency: advertisingAccountModel.currency,
        })
        .from(table)
        .innerJoin(
          advertisingAccountModel,
          eq(advertisingAccountModel.id, table.advertisingAccountId),
        )
        .where(
          and(
            eq(table.workspaceId, input.workspaceId),
            inArray(keyColumn, keys),
          ),
        )
      for (const row of rows) {
        labels.set(`${row.network}:${level}:${row.key}`, {
          name: row.name,
          currency: row.currency,
        })
      }
    }
    return labels
  },

  async findAccount(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select()
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.id, input.id),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async countActiveAccounts(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
        ),
      )
    return row?.count ?? 0
  },

  /** Access paths of the accounts, for the sync (which authorization reads which account). */
  async listAccessPaths(
    input: { workspaceId: string; accountIds: readonly string[] },
    tx: DatabaseClient = db,
  ) {
    if (input.accountIds.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(advertisingAccountAccessModel)
      .where(
        and(
          eq(advertisingAccountAccessModel.workspaceId, input.workspaceId),
          inArray(
            advertisingAccountAccessModel.advertisingAccountId,
            input.accountIds as string[],
          ),
        ),
      )
  },

  /**
   * What the stored access paths of one authorization say: whether any is
   * active, and whether any was lost because the authorization must be
   * reconnected. Read through the workspace's access index (a workspace has
   * few paths per authorization kind).
   */
  async findAuthorizationAccessEvidence(
    input: {
      workspaceId: string
      authorizationKind: AdvertisingAuthorizationKind
      authorizationId: string
    },
    tx: DatabaseClient = db,
  ): Promise<{ hasActivePath: boolean; hasReconnectRequiredPath: boolean }> {
    const pathCondition = sql`${advertisingAccountAccessModel.workspaceId} = ${input.workspaceId} AND ${advertisingAccountAccessModel.authorizationKind} = ${input.authorizationKind} AND ${advertisingAccountAccessModel.authorizationId} = ${input.authorizationId}`
    const result = await tx.execute<{
      hasActivePath: boolean
      hasReconnectRequiredPath: boolean
    }>(sql`
      SELECT
        EXISTS (SELECT 1 FROM ${advertisingAccountAccessModel} WHERE ${pathCondition} AND ${advertisingAccountAccessModel.status} = 'active') AS "hasActivePath",
        EXISTS (SELECT 1 FROM ${advertisingAccountAccessModel} WHERE ${pathCondition} AND ${advertisingAccountAccessModel.status} = 'lost' AND ${advertisingAccountAccessModel.lastErrorCategory} = 'reconnectRequired') AS "hasReconnectRequiredPath"
    `)
    const [row] = result.rows
    return {
      hasActivePath: row?.hasActivePath === true,
      hasReconnectRequiredPath: row?.hasReconnectRequiredPath === true,
    }
  },

  /**
   * The ad accounts reached through one authorization (any status of their
   * path), or through every authorization of one kind when no id is given,
   * a page at a time by account id (keyset over the workspace's access index).
   */
  async listAuthorizationAccountKeys(
    input: {
      workspaceId: string
      authorizationKind: AdvertisingAuthorizationKind
      authorizationId: string | null
      afterAccountId: string | null
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<
    {
      accountId: string
      network: AdvertisingNetwork
      accountKey: string
    }[]
  > {
    return await tx
      .selectDistinct({
        accountId: advertisingAccountModel.id,
        network: advertisingAccountModel.network,
        accountKey: advertisingAccountModel.accountKey,
      })
      .from(advertisingAccountAccessModel)
      .innerJoin(
        advertisingAccountModel,
        eq(
          advertisingAccountModel.id,
          advertisingAccountAccessModel.advertisingAccountId,
        ),
      )
      .where(
        and(
          eq(advertisingAccountAccessModel.workspaceId, input.workspaceId),
          eq(
            advertisingAccountAccessModel.authorizationKind,
            input.authorizationKind,
          ),
          input.authorizationId === null
            ? undefined
            : eq(
                advertisingAccountAccessModel.authorizationId,
                input.authorizationId,
              ),
          input.afterAccountId === null
            ? undefined
            : gt(advertisingAccountModel.id, input.afterAccountId),
        ),
      )
      .orderBy(asc(advertisingAccountModel.id))
      .limit(input.limit)
  },

  /** The highest discovery generation of a network (the next pass uses it + 1). */
  async getNextDiscoveryGeneration(
    input: { workspaceId: string; network: AdvertisingNetwork },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        maxGeneration: sql<number>`GREATEST(
          COALESCE(MAX(${advertisingAccountModel.lastSeenGeneration}), 0),
          COALESCE((SELECT MAX(d."lastTraversalGeneration") FROM ${advertisingAuthorizationDiscoveryModel} d WHERE d."workspaceId" = ${input.workspaceId} AND d."network" = ${input.network}), 0)
        )::int`,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network),
        ),
      )
    return (row?.maxGeneration ?? 0) + 1
  },

  /** Of these accounts, the waiting rows of ones that no longer sync (left out, access lost) stop being due; a running pass is left to end. One slice per call. */
  async parkSyncStatesExcept(
    input: {
      workspaceId: string
      advertisingAccountIds: readonly string[]
      keepAccountIds: readonly string[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.advertisingAccountIds.length === 0) {
      return
    }
    await tx
      .update(advertisingSyncStateModel)
      .set({ cadenceMinutes: null, nextSyncAt: null })
      .where(
        and(
          eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
          inArray(advertisingSyncStateModel.status, ["idle", "queued"]),
          inArray(advertisingSyncStateModel.advertisingAccountId, [
            ...input.advertisingAccountIds,
          ]),
          input.keepAccountIds.length === 0
            ? undefined
            : notInArray(
                advertisingSyncStateModel.advertisingAccountId,
                input.keepAccountIds as string[],
              ),
        ),
      )
  },

  /**
   * Every ad of an account that has other ids a fact can carry (TikTok creative
   * ids of an Upgraded Smart+ ad), tombstoned ads included (history keeps its
   * mapping): the insight read folds those ids into the ad's own key.
   */
  async listAdAliases(
    input: { workspaceId: string; advertisingAccountId: string },
    tx: DatabaseClient = db,
  ): Promise<{ adKey: string; aliasKeys: string[] }[]> {
    return await tx
      .select({
        adKey: advertisingAdModel.adKey,
        aliasKeys: advertisingAdModel.aliasKeys,
      })
      .from(advertisingAdModel)
      .where(
        and(
          eq(advertisingAdModel.workspaceId, input.workspaceId),
          eq(
            advertisingAdModel.advertisingAccountId,
            input.advertisingAccountId,
          ),
          sql`cardinality(${advertisingAdModel.aliasKeys}) > 0`,
        ),
      )
  },

  /** Stores what a probe learned about an account (e.g. `hourlyInsights`: `available` / `unavailable`), keeping the other keys. */
  async setAccountCapability(
    input: {
      workspaceId: string
      id: string
      capability: string
      value: string
    },
    tx: DatabaseClient = db,
  ) {
    await tx
      .update(advertisingAccountModel)
      .set({
        capabilities: sql`${advertisingAccountModel.capabilities} || jsonb_build_object(${input.capability}::text, ${input.value}::text)`,
      })
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.id, input.id),
        ),
      )
  },

  async ensureSyncStates(
    input: {
      workspaceId: string
      /** The inventory's unless said. */
      kind?: AdvertisingSyncKind
      states: readonly {
        advertisingAccountId: string
        cadenceMinutes: number | null
        nextSyncAt: Date
      }[]
    },
    tx: DatabaseClient = db,
  ) {
    for (const batch of splitIntoBatches(
      input.states,
      INVENTORY_UPSERT_BATCH_SIZE,
    )) {
      await tx
        .insert(advertisingSyncStateModel)
        .values(
          batch.map((state) => ({
            workspaceId: input.workspaceId,
            advertisingAccountId: state.advertisingAccountId,
            kind: input.kind ?? "inventory",
            cadenceMinutes: state.cadenceMinutes,
            nextSyncAt: state.cadenceMinutes === null ? null : state.nextSyncAt,
          })),
        )
        .onConflictDoUpdate({
          target: [
            advertisingSyncStateModel.advertisingAccountId,
            advertisingSyncStateModel.kind,
          ],
          // The cadence follows the budget; a waiting row is due again only when it has one.
          set: {
            cadenceMinutes: sql`excluded."cadenceMinutes"`,
            nextSyncAt: sql`CASE WHEN excluded."cadenceMinutes" IS NULL THEN NULL ELSE COALESCE(${advertisingSyncStateModel.nextSyncAt}, excluded."nextSyncAt") END`,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          },
        })
    }
  },

  /**
   * Stamps `lastReportRequestedAt` on one batch of the workspace's accounts of
   * a network (all of them, or one `accountKey`) whose stamp is older than
   * `debounceMs`: at most `REPORT_STAMP_BATCH_SIZE`, the oldest stamp first
   * (never stamped first), so repeated calls reach every account. Each account
   * is stamped in its own short transaction under its gate (gate before row,
   * like every account writer; no gate held while waiting for another): a
   * busy account is waited for up to `REPORT_STAMP_LOCK_TIMEOUT`, then
   * skipped and returned, for the caller to exclude from its next batch.
   * `hasMore` = the batch was full, more stale accounts may remain.
   */
  async stampReportRequestedAt(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      accountKey?: string
      now: Date
      debounceMs: number
      excludedAccountIds?: readonly string[]
    },
    tx: DatabaseClient = db,
  ): Promise<{ skippedAccountIds: string[]; hasMore: boolean }> {
    const excludedAccountIds = input.excludedAccountIds ?? []
    const staleBefore = new Date(input.now.getTime() - input.debounceMs)
    const isStaleCondition = sql`(${advertisingAccountModel.lastReportRequestedAt} IS NULL OR ${advertisingAccountModel.lastReportRequestedAt} < ${staleBefore})`
    const staleAccounts = await tx
      .select({
        id: advertisingAccountModel.id,
        accountKey: advertisingAccountModel.accountKey,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network),
          input.accountKey
            ? eq(advertisingAccountModel.accountKey, input.accountKey)
            : undefined,
          excludedAccountIds.length === 0
            ? undefined
            : notInArray(advertisingAccountModel.id, [...excludedAccountIds]),
          isStaleCondition,
        ),
      )
      .orderBy(
        sql`${advertisingAccountModel.lastReportRequestedAt} ASC NULLS FIRST`,
        asc(advertisingAccountModel.accountKey),
      )
      .limit(REPORT_STAMP_BATCH_SIZE)
    const skippedAccountIds: string[] = []
    for (const account of staleAccounts) {
      try {
        await tx.transaction(async (client) => {
          await setLocalLockTimeout(client, REPORT_STAMP_LOCK_TIMEOUT)
          await adsAttentionGateRepository.lockAccountGates(
            [
              {
                workspaceId: input.workspaceId,
                network: input.network,
                adAccountKey: account.accountKey,
              },
            ],
            client,
          )
          await client
            .update(advertisingAccountModel)
            .set({ lastReportRequestedAt: input.now })
            .where(
              and(
                eq(advertisingAccountModel.workspaceId, input.workspaceId),
                eq(advertisingAccountModel.id, account.id),
                isStaleCondition,
              ),
            )
        })
      } catch (error) {
        if (!isLockTimeoutError(error)) {
          throw error
        }
        skippedAccountIds.push(account.id)
      }
    }
    return {
      skippedAccountIds,
      hasMore: staleAccounts.length === REPORT_STAMP_BATCH_SIZE,
    }
  },

  /** Accounts the network proved gone (lifecycle `deleted`) and whose tombstone is older than `before`. */
  async listDeletedAccounts(
    input: { before: Date; limit: number },
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select({
        id: advertisingAccountModel.id,
        workspaceId: advertisingAccountModel.workspaceId,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.lifecycle, "deleted"),
          sql`${advertisingAccountModel.tombstonedAt} < ${input.before}`,
        ),
      )
      .limit(input.limit)
  },

  /** Workspaces with an active account of the network: the consumers that share its credential's budget (before any sync state exists). */
  async countSyncingWorkspaces(
    input: { network: AdvertisingNetwork; credentialId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        count: sql<number>`count(DISTINCT ${advertisingAccountModel.workspaceId})::int`,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.network, input.network),
          eq(advertisingAccountModel.credentialId, input.credentialId),
          eq(advertisingAccountModel.lifecycle, "active"),
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
        ),
      )
    return row?.count ?? 0
  },

  /** Moves one account to the credential its workspace resolves now (a pass found it read through another one). */
  async setAccountCredential(
    input: { workspaceId: string; id: string; credentialId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(advertisingAccountModel)
      .set({ credentialId: input.credentialId })
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.id, input.id),
        ),
      )
  },

  /**
   * One bounded batch of credential reconciliation: active accounts of the
   * network whose stored `credentialId` is not the credential their workspace
   * resolves now (its credential owner's own one in effect, else the
   * platform's; the owner is the reseller tenant's owner, else the workspace
   * owner), computed here from `PlatformCredential` so a stale cache never
   * decides. `credentialOwnerId` limits it to one owner's workspaces (after
   * that owner's credential changed); null takes every workspace (a platform
   * change, and the hourly sweep that continues whatever a batch skipped).
   * Rows another transaction holds are skipped, not waited for: a short batch
   * is not proof that nothing is left. Returns what moved, and whether the
   * account waits with no cadence (only a new plan gives it one).
   */
  async reconcileCredentials(
    input: {
      network: AdvertisingNetwork
      credentialType: CredentialType
      credentialOwnerId: string | null
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<
    {
      workspaceId: string
      previousCredentialId: string | null
      credentialId: string | null
      isUnplanned: boolean
    }[]
  > {
    const credentialOwner = sql`COALESCE(t."ownerId", w."ownerId")`
    const ownerFilter = input.credentialOwnerId
      ? sql`AND ${credentialOwner} = ${input.credentialOwnerId}::bigint`
      : sql``
    const result = await tx.execute<{
      workspaceId: string
      previousCredentialId: string | null
      credentialId: string | null
      isUnplanned: boolean
    }>(sql`
      WITH target AS (
        SELECT a."id", a."workspaceId", a."credentialId" AS "previousCredentialId", effective."credentialId"
        FROM ${advertisingAccountModel} a
        JOIN "Workspace" w ON w."id" = a."workspaceId"
        LEFT JOIN "Tenant" t ON t."id" = w."tenantId" AND w."tenantId" <> ${ROOT_TENANT_ID}::bigint
        CROSS JOIN LATERAL (
          SELECT COALESCE(
            (SELECT pc."id"::text FROM "PlatformCredential" pc
              WHERE pc."userId" = ${credentialOwner}
                AND pc."type" = ${input.credentialType}
                AND pc."usePlatformCredential" = false),
            (SELECT pc."id"::text FROM "PlatformCredential" pc
              WHERE pc."userId" IS NULL AND pc."type" = ${input.credentialType})
          ) AS "credentialId"
        ) effective
        WHERE a."network" = ${input.network}
          AND a."lifecycle" = 'active'
          AND a."tombstonedAt" IS NULL
          AND a."credentialId" IS DISTINCT FROM effective."credentialId"
          ${ownerFilter}
        ORDER BY a."id"
        LIMIT ${input.limit}
        FOR UPDATE OF a SKIP LOCKED
      )
      UPDATE ${advertisingAccountModel} a
      SET "credentialId" = target."credentialId"
      FROM target
      WHERE a."id" = target."id"
      RETURNING
        target."workspaceId"::text AS "workspaceId",
        target."previousCredentialId" AS "previousCredentialId",
        target."credentialId" AS "credentialId",
        NOT EXISTS (
          SELECT 1 FROM ${advertisingSyncStateModel} s
          WHERE s."workspaceId" = a."workspaceId"
            AND s."advertisingAccountId" = a."id"
            AND s."kind" = 'inventory'
            AND s."cadenceMinutes" IS NOT NULL
        ) AS "isUnplanned"
    `)
    return result.rows
  },

  /** The same count for every credential of the network at once (the scanner's one aggregate per network). */
  async countSyncingWorkspacesByCredential(
    input: { network: AdvertisingNetwork },
    tx: DatabaseClient = db,
  ): Promise<{ credentialId: string; count: number }[]> {
    const rows = await tx
      .select({
        credentialId: advertisingAccountModel.credentialId,
        count: sql<number>`count(DISTINCT ${advertisingAccountModel.workspaceId})::int`,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.network, input.network),
          eq(advertisingAccountModel.lifecycle, "active"),
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
          sql`${advertisingAccountModel.credentialId} IS NOT NULL`,
        ),
      )
      .groupBy(advertisingAccountModel.credentialId)
    return rows.flatMap((row) =>
      row.credentialId
        ? [{ credentialId: row.credentialId, count: row.count }]
        : [],
    )
  },
}

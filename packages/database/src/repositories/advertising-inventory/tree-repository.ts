import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  inArray,
  notInArray,
  or,
  type SQL,
  sql,
} from "../../client"
import type {
  AdvertisingAccountLifecycle,
  AdvertisingEntityStatus,
  AdvertisingNetwork,
} from "../../partials"
import {
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
} from "../../schema"
import { escapeLikePattern } from "../../utils"

/**
 * The read side of the Ads > Campaigns tree (Stage 3 PR 2): the inventory
 * tables as they are, one level at a time, filtered, sorted and paged in the
 * database. Every query is scoped to the workspace and leaves out accounts the
 * workspace no longer reads (not selected, deleted, tombstoned).
 */

export type TreeLevel = "campaign" | "adSet" | "ad"

/**
 * The accounts whose objects are listed: every account but a deleted one. Which
 * accounts the workspace chose is the caller's `accountScope` (the current
 * selection), not the stored lifecycle, which lags a change until the next
 * discovery and is rewritten by access reconciliation.
 */
const HIDDEN_ACCOUNT_LIFECYCLE: AdvertisingAccountLifecycle = "deleted"

/** Per network, the account keys the workspace chose; a network left out is not narrowed. */
export type TreeAccountScope = Partial<
  Record<AdvertisingNetwork, readonly string[]>
>

const accountScopeWhere = (scope: TreeAccountScope): SQL | undefined => {
  const narrowed = Object.entries(scope).map(([network, keys]) =>
    and(
      eq(advertisingAccountModel.network, network as AdvertisingNetwork),
      keys.length === 0
        ? sql`false`
        : inArray(advertisingAccountModel.accountKey, [...keys]),
    ),
  )
  if (narrowed.length === 0) {
    return
  }
  const narrowedNetworks = Object.keys(scope) as AdvertisingNetwork[]
  return or(
    notInArray(advertisingAccountModel.network, narrowedNetworks),
    ...narrowed,
  )
}

export type TreeStatusFilter = AdvertisingEntityStatus | "any"
/**
 * `notDeleted` (the default) is "all but deleted": it keeps the objects the
 * network no longer lists. `unlisted` is a tombstone (`tombstonedAt`), `deleted`
 * only what the network itself reported as deleted or removed.
 */
export type TreePresenceFilter =
  | "notDeleted"
  | "listed"
  | "unlisted"
  | "deleted"
  | "all"
export type TreeSortKey =
  | "name"
  | "status"
  | "lastSyncedAt"
  | "startAt"
  | "endAt"
  | "dailyBudget"

export type TreeListInput = {
  workspaceId: string
  level: TreeLevel
  /** Our id of the campaign (level `adSet`) or the ad set (level `ad`) whose children are listed. */
  parentId: string | null
  search: string | null
  /** The networks to read; the caller has already removed the ones the tenant hides. */
  networks: readonly AdvertisingNetwork[]
  accountScope: TreeAccountScope
  /** The network's own account id (`accountKey`). */
  adAccountKey: string | null
  /** Our id of the one object wanted (the explanation of a single row); the parent and paging filters still apply. */
  entityId?: string
  status: TreeStatusFilter
  presence: TreePresenceFilter
  sort: TreeSortKey
  direction: "asc" | "desc"
  limit: number
  offset: number
}

export type TreeEntityRow = {
  id: string
  key: string
  level: TreeLevel
  network: AdvertisingNetwork
  name: string | null
  status: AdvertisingEntityStatus
  configuredStatus: string | null
  effectiveStatus: string | null
  providerStatus: string | null
  statusReasons: string[]
  reviewStatus: string | null
  tombstonedAt: Date | null
  lastSeenAt: Date | null
  providerCreatedAt: Date | null
  providerUpdatedAt: Date | null
  account: {
    id: string
    accountKey: string
    name: string | null
    currency: string | null
    timezone: string | null
    lifecycle: AdvertisingAccountLifecycle
    /** The network-neutral state of the account itself (disabled, closed, with issues). */
    status: AdvertisingEntityStatus
  }
  campaignKey: string | null
  adSetKey: string | null
  /** Our ids of the campaign and ad set above this object (null where there is none). */
  campaignId: string | null
  adSetId: string | null
  /** Campaign and ad set only: an ad has no budget, schedule or bid of its own. */
  settings: {
    dailyBudget: string | null
    lifetimeBudget: string | null
    spendCap: string | null
    budgetCurrency: string | null
    startAt: Date | null
    endAt: Date | null
    bidStrategy: string | null
    bidAmount: string | null
    /** Google campaigns only; null = not read. */
    budgetKey: string | null
    isBudgetShared: boolean | null
    budgetReferenceCount: number | null
  } | null
}

export type TreeChildCounts = { adSets: number; ads: number }

const accountColumns = {
  accountId: advertisingAccountModel.id,
  network: advertisingAccountModel.network,
  accountKey: advertisingAccountModel.accountKey,
  accountName: advertisingAccountModel.name,
  accountCurrency: advertisingAccountModel.currency,
  accountTimezone: advertisingAccountModel.timezone,
  accountLifecycle: advertisingAccountModel.lifecycle,
  accountStatus: advertisingAccountModel.status,
}

const tableOf = (level: TreeLevel) => {
  switch (level) {
    case "campaign":
      return advertisingCampaignModel
    case "adSet":
      return advertisingAdSetModel
    case "ad":
      return advertisingAdModel
    default:
      return level satisfies never
  }
}

/** The columns every level has. */
const entityColumnsOf = (table: ReturnType<typeof tableOf>) => ({
  id: table.id,
  name: table.name,
  status: table.status,
  configuredStatus: table.configuredStatus,
  effectiveStatus: table.effectiveStatus,
  providerStatus: table.providerStatus,
  statusReasons: table.statusReasons,
  reviewStatus: table.reviewStatus,
  tombstonedAt: table.tombstonedAt,
  lastSeenAt: table.lastSeenAt,
  providerCreatedAt: table.providerCreatedAt,
  providerUpdatedAt: table.providerUpdatedAt,
})

const whereOf = (input: TreeListInput): SQL | undefined => {
  const table = tableOf(input.level)
  const keyColumn = keyColumnOf(input.level)
  const needle = input.search?.trim() ?? ""
  return and(
    eq(table.workspaceId, input.workspaceId),
    input.entityId === undefined ? undefined : eq(table.id, input.entityId),
    sql`${advertisingAccountModel.lifecycle} <> ${HIDDEN_ACCOUNT_LIFECYCLE}`,
    sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
    inArray(advertisingAccountModel.network, [...input.networks]),
    accountScopeWhere(input.accountScope),
    input.adAccountKey === null
      ? undefined
      : eq(advertisingAccountModel.accountKey, input.adAccountKey),
    input.status === "any" ? undefined : eq(table.status, input.status),
    presenceWhere(table, input.presence),
    parentWhere(input),
    needle === ""
      ? undefined
      : sql`(${table.name} ILIKE ${`%${escapeLikePattern(needle)}%`} ESCAPE '\\' OR ${keyColumn} = ${needle})`,
  )
}

const presenceWhere = (
  table: ReturnType<typeof tableOf>,
  presence: TreePresenceFilter,
): SQL | undefined => {
  switch (presence) {
    case "all":
      return
    case "notDeleted":
      return sql`${table.status} <> 'deleted'`
    case "deleted":
      return sql`${table.status} = 'deleted'`
    case "unlisted":
      return sql`${table.status} <> 'deleted' AND ${table.tombstonedAt} IS NOT NULL`
    case "listed":
      return sql`${table.status} <> 'deleted' AND ${table.tombstonedAt} IS NULL`
    default:
      return presence satisfies never
  }
}

const parentWhere = (input: TreeListInput): SQL | undefined => {
  if (input.parentId === null) {
    return
  }
  // The parent's own account leads the condition (the child indexes start with it); a parent of another workspace matches nothing.
  switch (input.level) {
    case "adSet":
      return and(
        sql`${advertisingAdSetModel.advertisingAccountId} = (SELECT p."advertisingAccountId" FROM ${advertisingCampaignModel} p WHERE p."id" = ${input.parentId} AND p."workspaceId" = ${input.workspaceId})`,
        eq(advertisingAdSetModel.advertisingCampaignId, input.parentId),
      )
    case "ad":
      return and(
        sql`${advertisingAdModel.advertisingAccountId} = (SELECT p."advertisingAccountId" FROM ${advertisingAdSetModel} p WHERE p."id" = ${input.parentId} AND p."workspaceId" = ${input.workspaceId})`,
        eq(advertisingAdModel.advertisingAdSetId, input.parentId),
      )
    case "campaign":
      // A campaign has no parent object: the account filter is its parent.
      return
    default:
      return input.level satisfies never
  }
}

function keyColumnOf(level: TreeLevel) {
  switch (level) {
    case "campaign":
      return advertisingCampaignModel.campaignKey
    case "adSet":
      return advertisingAdSetModel.adSetKey
    case "ad":
      return advertisingAdModel.adKey
    default:
      return level satisfies never
  }
}

/** Columns only campaigns and ad sets have; an ad sorts by name instead. */
const settingsColumnOf = (
  level: Exclude<TreeLevel, "ad">,
  key: "startAt" | "endAt" | "dailyBudget",
) => {
  const table =
    level === "campaign" ? advertisingCampaignModel : advertisingAdSetModel
  return table[key]
}

const sortExpression = (
  level: TreeLevel,
  key: TreeSortKey,
  direction: "asc" | "desc",
): SQL => {
  const table = tableOf(level)
  const order = direction === "asc" ? sql`ASC` : sql`DESC`
  const byName = sql`lower(${table.name}) ${order} NULLS LAST`
  switch (key) {
    case "name":
      return byName
    case "status":
      return sql`${table.status} ${order}`
    case "lastSyncedAt":
      return sql`${table.lastSeenAt} ${order} NULLS LAST`
    case "startAt":
    case "endAt":
    case "dailyBudget":
      return level === "ad"
        ? byName
        : sql`${settingsColumnOf(level, key)} ${order} NULLS LAST`
    default:
      return key satisfies never
  }
}

const settingsOf = (row: {
  dailyBudget: string | null
  lifetimeBudget: string | null
  spendCap: string | null
  budgetCurrency: string | null
  startAt: Date | null
  endAt: Date | null
  bidStrategy: string | null
  bidAmount?: string | null
  budgetKey?: string | null
  isBudgetShared?: boolean | null
  budgetReferenceCount?: number | null
}): NonNullable<TreeEntityRow["settings"]> => ({
  dailyBudget: row.dailyBudget,
  lifetimeBudget: row.lifetimeBudget,
  spendCap: row.spendCap,
  budgetCurrency: row.budgetCurrency,
  startAt: row.startAt,
  endAt: row.endAt,
  bidStrategy: row.bidStrategy,
  bidAmount: row.bidAmount ?? null,
  budgetKey: row.budgetKey ?? null,
  isBudgetShared: row.isBudgetShared ?? null,
  budgetReferenceCount: row.budgetReferenceCount ?? null,
})

const accountOf = (row: {
  accountId: string
  accountKey: string
  accountName: string | null
  accountCurrency: string | null
  accountTimezone: string | null
  accountLifecycle: AdvertisingAccountLifecycle
  accountStatus: AdvertisingEntityStatus
}) => ({
  id: row.accountId,
  accountKey: row.accountKey,
  name: row.accountName,
  currency: row.accountCurrency,
  timezone: row.accountTimezone,
  lifecycle: row.accountLifecycle,
  status: row.accountStatus,
})

const joinAccount = (table: ReturnType<typeof tableOf>) =>
  and(
    eq(advertisingAccountModel.workspaceId, table.workspaceId),
    eq(advertisingAccountModel.id, table.advertisingAccountId),
  )

async function selectCampaigns(
  input: TreeListInput,
  where: SQL | undefined,
  tx: DatabaseClient,
): Promise<TreeEntityRow[]> {
  const table = advertisingCampaignModel
  const found = await tx
    .select({
      ...entityColumnsOf(table),
      ...accountColumns,
      key: table.campaignKey,
      dailyBudget: table.dailyBudget,
      lifetimeBudget: table.lifetimeBudget,
      spendCap: table.spendCap,
      budgetCurrency: table.budgetCurrency,
      startAt: table.startAt,
      endAt: table.endAt,
      bidStrategy: table.bidStrategy,
      budgetKey: table.budgetKey,
      isBudgetShared: table.isBudgetShared,
      budgetReferenceCount: table.budgetReferenceCount,
    })
    .from(table)
    .innerJoin(advertisingAccountModel, joinAccount(table))
    .where(where)
    .orderBy(
      sortExpression("campaign", input.sort, input.direction),
      asc(table.id),
    )
    .limit(input.limit)
    .offset(input.offset)
  return found.map((row) => ({
    ...row,
    level: "campaign" as const,
    account: accountOf(row),
    campaignKey: null,
    adSetKey: null,
    campaignId: null,
    adSetId: null,
    settings: settingsOf(row),
  }))
}

async function selectAdSets(
  input: TreeListInput,
  where: SQL | undefined,
  tx: DatabaseClient,
): Promise<TreeEntityRow[]> {
  const table = advertisingAdSetModel
  const found = await tx
    .select({
      ...entityColumnsOf(table),
      ...accountColumns,
      key: table.adSetKey,
      campaignId: table.advertisingCampaignId,
      campaignKey: table.campaignKey,
      dailyBudget: table.dailyBudget,
      lifetimeBudget: table.lifetimeBudget,
      spendCap: table.spendCap,
      budgetCurrency: table.budgetCurrency,
      startAt: table.startAt,
      endAt: table.endAt,
      bidStrategy: table.bidStrategy,
      bidAmount: table.bidAmount,
    })
    .from(table)
    .innerJoin(advertisingAccountModel, joinAccount(table))
    .where(where)
    .orderBy(
      sortExpression("adSet", input.sort, input.direction),
      asc(table.id),
    )
    .limit(input.limit)
    .offset(input.offset)
  return found.map((row) => ({
    ...row,
    level: "adSet" as const,
    account: accountOf(row),
    adSetKey: null,
    adSetId: null,
    settings: settingsOf(row),
  }))
}

async function selectAds(
  input: TreeListInput,
  where: SQL | undefined,
  tx: DatabaseClient,
): Promise<TreeEntityRow[]> {
  const table = advertisingAdModel
  const found = await tx
    .select({
      ...entityColumnsOf(table),
      ...accountColumns,
      key: table.adKey,
      campaignId: table.advertisingCampaignId,
      adSetId: table.advertisingAdSetId,
      campaignKey: table.campaignKey,
      adSetKey: table.adSetKey,
    })
    .from(table)
    .innerJoin(advertisingAccountModel, joinAccount(table))
    .where(where)
    .orderBy(sortExpression("ad", input.sort, input.direction), asc(table.id))
    .limit(input.limit)
    .offset(input.offset)
  return found.map((row) => ({
    ...row,
    level: "ad" as const,
    account: accountOf(row),
    settings: null,
  }))
}

const selectPage = (
  input: TreeListInput,
  where: SQL | undefined,
  tx: DatabaseClient,
): Promise<TreeEntityRow[]> => {
  switch (input.level) {
    case "campaign":
      return selectCampaigns(input, where, tx)
    case "adSet":
      return selectAdSets(input, where, tx)
    case "ad":
      return selectAds(input, where, tx)
    default:
      return input.level satisfies never
  }
}

async function countLevel(
  input: TreeListInput,
  where: SQL | undefined,
  tx: DatabaseClient,
): Promise<number> {
  const table = tableOf(input.level)
  const [row] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(table)
    .innerJoin(advertisingAccountModel, joinAccount(table))
    .where(where)
  return row?.total ?? 0
}

export const advertisingTreeRepository = {
  /** One page of one level, and how many rows match in all (same filters). */
  async listLevel(
    input: TreeListInput,
    tx: DatabaseClient = db,
  ): Promise<{ rows: TreeEntityRow[]; total: number }> {
    const where = whereOf(input)
    const [rows, total] = await Promise.all([
      selectPage(input, where, tx),
      countLevel(input, where, tx),
    ])
    return { rows, total }
  },

  /**
   * The children of the page's rows that the default expansion lists (every
   * one the network has not reported deleted, an unlisted one included, so a
   * count always equals what opens), one grouped query per child level:
   * campaigns count ad sets and ads, ad sets count ads. Each is constrained by
   * the parents' account first, the lead column of the child indexes.
   */
  async countChildren(
    input: {
      workspaceId: string
      level: Exclude<TreeLevel, "ad">
      parents: readonly { id: string; accountId: string }[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, TreeChildCounts>> {
    const counts = new Map<string, TreeChildCounts>(
      input.parents.map((parent) => [parent.id, { adSets: 0, ads: 0 }]),
    )
    if (input.parents.length === 0) {
      return counts
    }
    const parentIds = input.parents.map((parent) => parent.id)
    const accountIds = [
      ...new Set(input.parents.map((parent) => parent.accountId)),
    ]
    const adParent =
      input.level === "campaign"
        ? advertisingAdModel.advertisingCampaignId
        : advertisingAdModel.advertisingAdSetId
    const [adSetRows, adRows] = await Promise.all([
      input.level === "campaign"
        ? tx
            .select({
              parentId: advertisingAdSetModel.advertisingCampaignId,
              total: sql<number>`count(*)::int`,
            })
            .from(advertisingAdSetModel)
            .where(
              and(
                eq(advertisingAdSetModel.workspaceId, input.workspaceId),
                inArray(advertisingAdSetModel.advertisingAccountId, accountIds),
                inArray(advertisingAdSetModel.advertisingCampaignId, parentIds),
                sql`${advertisingAdSetModel.status} <> 'deleted'`,
              ),
            )
            .groupBy(advertisingAdSetModel.advertisingCampaignId)
        : Promise.resolve([]),
      tx
        .select({ parentId: adParent, total: sql<number>`count(*)::int` })
        .from(advertisingAdModel)
        .where(
          and(
            eq(advertisingAdModel.workspaceId, input.workspaceId),
            inArray(advertisingAdModel.advertisingAccountId, accountIds),
            inArray(adParent, parentIds),
            sql`${advertisingAdModel.status} <> 'deleted'`,
          ),
        )
        .groupBy(adParent),
    ])
    for (const row of adSetRows) {
      const entry = counts.get(row.parentId)
      if (entry) {
        entry.adSets = row.total
      }
    }
    for (const row of adRows) {
      const entry = counts.get(row.parentId)
      if (entry) {
        entry.ads = row.total
      }
    }
    return counts
  },

  /**
   * What one object has under it in our copy, by the network's own keys (the
   * counts `countChildren` gives a list row, without needing our ids): a
   * campaign counts its ad sets and ads, an ad set its ads, an ad has none.
   * Objects the network reported deleted are left out. Zero when the object or
   * its account is not in the copy.
   */
  async countChildrenOfObject(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      accountKey: string
      level: TreeLevel
      key: string
    },
    tx: DatabaseClient = db,
  ): Promise<TreeChildCounts> {
    if (input.level === "ad") {
      return { adSets: 0, ads: 0 }
    }
    const [account] = await tx
      .select({ id: advertisingAccountModel.id })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network),
          eq(advertisingAccountModel.accountKey, input.accountKey),
        ),
      )
      .limit(1)
    if (!account) {
      return { adSets: 0, ads: 0 }
    }
    const parentTable =
      input.level === "campaign"
        ? advertisingCampaignModel
        : advertisingAdSetModel
    const parentKey =
      input.level === "campaign"
        ? advertisingCampaignModel.campaignKey
        : advertisingAdSetModel.adSetKey
    // The parent's id first (unique on account + key), so the child counts use the child indexes.
    const [parent] = await tx
      .select({ id: parentTable.id })
      .from(parentTable)
      .where(
        and(
          eq(parentTable.workspaceId, input.workspaceId),
          eq(parentTable.advertisingAccountId, account.id),
          eq(parentKey, input.key),
        ),
      )
      .limit(1)
    if (!parent) {
      return { adSets: 0, ads: 0 }
    }
    const counts = await advertisingTreeRepository.countChildren(
      {
        workspaceId: input.workspaceId,
        level: input.level,
        parents: [{ id: parent.id, accountId: account.id }],
      },
      tx,
    )
    return counts.get(parent.id) ?? { adSets: 0, ads: 0 }
  },

  /** The accounts the tree lists (same rules as its rows): the account filter. */
  async listTreeAccounts(
    input: {
      workspaceId: string
      networks: readonly AdvertisingNetwork[]
      accountScope: TreeAccountScope
    },
    tx: DatabaseClient = db,
  ) {
    if (input.networks.length === 0) {
      return []
    }
    return await tx
      .select({
        id: advertisingAccountModel.id,
        network: advertisingAccountModel.network,
        accountKey: advertisingAccountModel.accountKey,
        name: advertisingAccountModel.name,
        currency: advertisingAccountModel.currency,
        timezone: advertisingAccountModel.timezone,
        lifecycle: advertisingAccountModel.lifecycle,
        status: advertisingAccountModel.status,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          sql`${advertisingAccountModel.lifecycle} <> ${HIDDEN_ACCOUNT_LIFECYCLE}`,
          sql`${advertisingAccountModel.tombstonedAt} IS NULL`,
          inArray(advertisingAccountModel.network, [...input.networks]),
          accountScopeWhere(input.accountScope),
        ),
      )
      .orderBy(
        asc(advertisingAccountModel.network),
        asc(sql`lower(${advertisingAccountModel.name})`),
        asc(advertisingAccountModel.id),
      )
  },
}

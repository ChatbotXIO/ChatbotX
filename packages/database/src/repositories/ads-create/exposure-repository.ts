import {
  type AnyColumn,
  and,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "../../client"
import {
  advertisingAccountModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
  advertisingInsightDailyModel,
} from "../../schema"

/** A campaign or ad set with the money fields the activation guard reads, as the inventory stores them. */
export type AdsBudgetObject = {
  level: "campaign" | "adSet"
  network: string
  adAccountKey: string
  /** The campaign key, or the ad set key. */
  key: string
  /** The campaign key of the object (its own for a campaign). */
  campaignKey: string
  configuredStatus: string | null
  dailyBudget: string | null
  lifetimeBudget: string | null
  /** The budget's currency, else the account's. */
  currency: string | null
  endAt: Date | null
  /** When the sync last saw it: a target not seen lately is no evidence. */
  lastSeenAt: Date | null
  /** Google: the budget resource and whether several campaigns share it. */
  budgetKey: string | null
  isBudgetShared: boolean | null
}

const activeAccount = () =>
  and(
    eq(advertisingAccountModel.lifecycle, "active"),
    isNull(advertisingAccountModel.tombstonedAt),
  )

const campaignSelect = {
  network: advertisingAccountModel.network,
  adAccountKey: advertisingAccountModel.accountKey,
  key: advertisingCampaignModel.campaignKey,
  configuredStatus: advertisingCampaignModel.configuredStatus,
  dailyBudget: advertisingCampaignModel.dailyBudget,
  lifetimeBudget: advertisingCampaignModel.lifetimeBudget,
  budgetCurrency: advertisingCampaignModel.budgetCurrency,
  accountCurrency: advertisingAccountModel.currency,
  endAt: advertisingCampaignModel.endAt,
  lastSeenAt: advertisingCampaignModel.lastSeenAt,
  budgetKey: advertisingCampaignModel.budgetKey,
  isBudgetShared: advertisingCampaignModel.isBudgetShared,
}

const adSetSelect = {
  network: advertisingAccountModel.network,
  adAccountKey: advertisingAccountModel.accountKey,
  key: advertisingAdSetModel.adSetKey,
  campaignKey: advertisingAdSetModel.campaignKey,
  configuredStatus: advertisingAdSetModel.configuredStatus,
  dailyBudget: advertisingAdSetModel.dailyBudget,
  lifetimeBudget: advertisingAdSetModel.lifetimeBudget,
  budgetCurrency: advertisingAdSetModel.budgetCurrency,
  accountCurrency: advertisingAccountModel.currency,
  endAt: advertisingAdSetModel.endAt,
  lastSeenAt: advertisingAdSetModel.lastSeenAt,
}

type CampaignRow = {
  network: string
  adAccountKey: string
  key: string
  configuredStatus: string | null
  dailyBudget: string | null
  lifetimeBudget: string | null
  budgetCurrency: string | null
  accountCurrency: string | null
  endAt: Date | null
  lastSeenAt: Date | null
  budgetKey: string | null
  isBudgetShared: boolean | null
}

const ofCampaign = (row: CampaignRow): AdsBudgetObject => ({
  level: "campaign",
  network: row.network,
  adAccountKey: row.adAccountKey,
  key: row.key,
  campaignKey: row.key,
  configuredStatus: row.configuredStatus,
  dailyBudget: row.dailyBudget,
  lifetimeBudget: row.lifetimeBudget,
  currency: row.budgetCurrency ?? row.accountCurrency,
  endAt: row.endAt,
  lastSeenAt: row.lastSeenAt,
  budgetKey: row.budgetKey,
  isBudgetShared: row.isBudgetShared,
})

const ofAdSet = (
  row: Omit<CampaignRow, "budgetKey" | "isBudgetShared"> & {
    campaignKey: string
  },
): AdsBudgetObject => ({
  level: "adSet",
  network: row.network,
  adAccountKey: row.adAccountKey,
  key: row.key,
  campaignKey: row.campaignKey,
  configuredStatus: row.configuredStatus,
  dailyBudget: row.dailyBudget,
  lifetimeBudget: row.lifetimeBudget,
  currency: row.budgetCurrency ?? row.accountCurrency,
  endAt: row.endAt,
  lastSeenAt: row.lastSeenAt,
  budgetKey: null,
  isBudgetShared: null,
})

export const adsExposureRepository = {
  /** The currency of one of the workspace's active ad accounts; null when the inventory does not know the account. */
  async findAccountCurrency(
    input: { workspaceId: string; network: string; accountKey: string },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ currency: advertisingAccountModel.currency })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network as "meta"),
          eq(advertisingAccountModel.accountKey, input.accountKey),
          activeAccount(),
        ),
      )
      .limit(1)
    return row?.currency ?? null
  },

  /** Every live (switched on, not removed) campaign and ad set of the workspace's active accounts that holds a budget, for the baseline of the guard. */
  async listBudgetObjects(
    input: { workspaceId: string; onStatuses: Record<string, string[]> },
    tx: DatabaseClient = db,
  ): Promise<AdsBudgetObject[]> {
    const onStatus = (network: string, status: AnyColumn) =>
      and(
        eq(advertisingAccountModel.network, network as "meta"),
        inArray(status, input.onStatuses[network] ?? []),
      )
    const networks = Object.keys(input.onStatuses)
    // One after another: they may share a transaction's single connection.
    const campaigns = await tx
      .select(campaignSelect)
      .from(advertisingCampaignModel)
      .innerJoin(
        advertisingAccountModel,
        and(
          eq(
            advertisingAccountModel.id,
            advertisingCampaignModel.advertisingAccountId,
          ),
          eq(
            advertisingAccountModel.workspaceId,
            advertisingCampaignModel.workspaceId,
          ),
        ),
      )
      .where(
        and(
          eq(advertisingCampaignModel.workspaceId, input.workspaceId),
          activeAccount(),
          isNull(advertisingCampaignModel.tombstonedAt),
          or(
            ...networks.map((network) =>
              onStatus(network, advertisingCampaignModel.configuredStatus),
            ),
          ),
        ),
      )
    const adSets = await tx
      .select(adSetSelect)
      .from(advertisingAdSetModel)
      .innerJoin(
        advertisingAccountModel,
        and(
          eq(
            advertisingAccountModel.id,
            advertisingAdSetModel.advertisingAccountId,
          ),
          eq(
            advertisingAccountModel.workspaceId,
            advertisingAdSetModel.workspaceId,
          ),
        ),
      )
      .where(
        and(
          eq(advertisingAdSetModel.workspaceId, input.workspaceId),
          activeAccount(),
          isNull(advertisingAdSetModel.tombstonedAt),
          or(
            ...networks.map((network) =>
              onStatus(network, advertisingAdSetModel.configuredStatus),
            ),
          ),
        ),
      )
    return [...campaigns.map(ofCampaign), ...adSets.map(ofAdSet)]
  },

  /** The named campaigns or ad sets of one network (any status), for the objects an activation turns on. */
  async findBudgetObjects(
    input: {
      workspaceId: string
      network: string
      level: "campaign" | "adSet"
      keys: readonly string[]
    },
    tx: DatabaseClient = db,
  ): Promise<AdsBudgetObject[]> {
    if (input.keys.length === 0) {
      return []
    }
    const network = input.network as "meta"
    if (input.level === "campaign") {
      const rows = await tx
        .select(campaignSelect)
        .from(advertisingCampaignModel)
        .innerJoin(
          advertisingAccountModel,
          and(
            eq(
              advertisingAccountModel.id,
              advertisingCampaignModel.advertisingAccountId,
            ),
            eq(
              advertisingAccountModel.workspaceId,
              advertisingCampaignModel.workspaceId,
            ),
          ),
        )
        .where(
          and(
            eq(advertisingCampaignModel.workspaceId, input.workspaceId),
            eq(advertisingAccountModel.network, network),
            activeAccount(),
            isNull(advertisingCampaignModel.tombstonedAt),
            inArray(advertisingCampaignModel.campaignKey, [...input.keys]),
          ),
        )
      return rows.map(ofCampaign)
    }
    const rows = await tx
      .select(adSetSelect)
      .from(advertisingAdSetModel)
      .innerJoin(
        advertisingAccountModel,
        and(
          eq(
            advertisingAccountModel.id,
            advertisingAdSetModel.advertisingAccountId,
          ),
          eq(
            advertisingAccountModel.workspaceId,
            advertisingAdSetModel.workspaceId,
          ),
        ),
      )
      .where(
        and(
          eq(advertisingAdSetModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, network),
          activeAccount(),
          isNull(advertisingAdSetModel.tombstonedAt),
          inArray(advertisingAdSetModel.adSetKey, [...input.keys]),
        ),
      )
    return rows.map(ofAdSet)
  },

  /** The ad sets of campaigns, any status (a campaign turned on takes its switched-on ad sets with it). */
  async listAdSetsOfCampaigns(
    input: {
      workspaceId: string
      network: string
      campaignKeys: readonly string[]
    },
    tx: DatabaseClient = db,
  ): Promise<AdsBudgetObject[]> {
    if (input.campaignKeys.length === 0) {
      return []
    }
    const rows = await tx
      .select(adSetSelect)
      .from(advertisingAdSetModel)
      .innerJoin(
        advertisingAccountModel,
        and(
          eq(
            advertisingAccountModel.id,
            advertisingAdSetModel.advertisingAccountId,
          ),
          eq(
            advertisingAccountModel.workspaceId,
            advertisingAdSetModel.workspaceId,
          ),
        ),
      )
      .where(
        and(
          eq(advertisingAdSetModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network as "meta"),
          activeAccount(),
          isNull(advertisingAdSetModel.tombstonedAt),
          inArray(advertisingAdSetModel.campaignKey, [...input.campaignKeys]),
        ),
      )
    return rows.map(ofAdSet)
  },

  /** Spend per currency over the stored daily rows since `since` (ad level, the ads' own rows), for the 7-day average baseline. */
  async sumSpendByCurrency(
    input: { workspaceId: string; since: Date },
    tx: DatabaseClient = db,
  ): Promise<{ currency: string; spend: string }[]> {
    const rows = await tx
      .select({
        currency: advertisingInsightDailyModel.currency,
        spend: sql<
          string | null
        >`sum(${advertisingInsightDailyModel.spend})::text`,
      })
      .from(advertisingInsightDailyModel)
      .where(
        and(
          eq(advertisingInsightDailyModel.workspaceId, input.workspaceId),
          eq(advertisingInsightDailyModel.entityLevel, "ad"),
          gte(advertisingInsightDailyModel.bucketStart, input.since),
        ),
      )
      .groupBy(advertisingInsightDailyModel.currency)
    return rows.flatMap((row) =>
      row.spend === null ? [] : [{ currency: row.currency, spend: row.spend }],
    )
  },
}

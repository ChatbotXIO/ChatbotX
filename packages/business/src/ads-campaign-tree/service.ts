import {
  type AdvertisingNetwork,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import {
  advertisingTreeRepository,
  type TreeAccountScope,
  type TreeChildCounts,
  type TreeEntityRow,
  type TreePresenceFilter,
} from "@chatbotx.io/database/repositories"
import {
  isAdsNetworkHidden,
  resolveWorkspaceHiddenFeatures,
} from "../ads-analytics/network-visibility"
import { adsSettingsService } from "../ads-settings/service"
import type {
  CampaignTreeRow,
  ListCampaignTreeInput,
  ListCampaignTreeOutput,
} from "./schema"

const toIso = (date: Date | null): string | null =>
  date ? date.toISOString() : null

/** A tombstone is "no longer listed"; only what the network itself reported deleted is `deleted`. */
const presenceOf = (row: TreeEntityRow): CampaignTreeRow["presence"] => {
  if (row.status === "deleted") {
    return "deleted"
  }
  return row.tombstonedAt === null ? "listed" : "unlisted"
}

const budgetKindOf = (
  settings: NonNullable<TreeEntityRow["settings"]>,
): NonNullable<CampaignTreeRow["settings"]>["budgetKind"] => {
  if (settings.isBudgetShared === true) {
    return "shared"
  }
  if (settings.dailyBudget !== null) {
    return "daily"
  }
  return settings.lifetimeBudget === null ? "none" : "lifetime"
}

const toTreeRow = (
  row: TreeEntityRow,
  counts: TreeChildCounts | undefined,
): CampaignTreeRow => ({
  id: row.id,
  level: row.level,
  network: row.network,
  key: row.key,
  name: row.name,
  status: row.status,
  configuredStatus: row.configuredStatus,
  effectiveStatus: row.effectiveStatus,
  providerStatus: row.providerStatus,
  statusReasons: row.statusReasons,
  reviewStatus: row.reviewStatus,
  presence: presenceOf(row),
  lastSyncedAt: toIso(row.lastSeenAt),
  providerCreatedAt: toIso(row.providerCreatedAt),
  providerUpdatedAt: toIso(row.providerUpdatedAt),
  account: {
    id: row.account.id,
    network: row.network,
    adAccountId: row.account.accountKey,
    name: row.account.name,
    currency: row.account.currency,
    timezone: row.account.timezone,
    lifecycle: row.account.lifecycle,
  },
  campaignKey: row.campaignKey,
  adSetKey: row.adSetKey,
  settings: row.settings && {
    dailyBudget: row.settings.dailyBudget,
    lifetimeBudget: row.settings.lifetimeBudget,
    spendCap: row.settings.spendCap,
    budgetCurrency: row.settings.budgetCurrency,
    budgetKind: budgetKindOf(row.settings),
    budgetKey: row.settings.budgetKey,
    sharedByCount: row.settings.budgetReferenceCount,
    startAt: toIso(row.settings.startAt),
    endAt: toIso(row.settings.endAt),
    bidStrategy: row.settings.bidStrategy,
    bidAmount: row.settings.bidAmount,
  },
  childCounts: row.level === "ad" ? null : (counts ?? { adSets: 0, ads: 0 }),
})

/** The networks the tenant shows (never a hidden one), narrowed to `network` when asked. */
async function visibleNetworksOf(
  workspaceId: string,
  network: AdvertisingNetwork | undefined,
): Promise<AdvertisingNetwork[]> {
  const hiddenFeatures = await resolveWorkspaceHiddenFeatures(workspaceId)
  return advertisingNetworks.options.filter(
    (candidate) =>
      !isAdsNetworkHidden(hiddenFeatures, candidate) &&
      (network === undefined || network === candidate),
  )
}

/** The accounts the workspace chose (Meta, TikTok); every account of a network with no choice. */
async function accountScopeOf(workspaceId: string): Promise<TreeAccountScope> {
  const selection = await adsSettingsService.getAdAccountSelection(workspaceId)
  return {
    ...(selection.meta ? { meta: selection.meta } : {}),
    ...(selection.tiktok ? { tiktok: selection.tiktok } : {}),
  }
}

/**
 * `deleted` is asked for by status as well as by presence: it must not be
 * emptied by the default "all but deleted".
 */
const presenceFor = (input: ListCampaignTreeInput): TreePresenceFilter =>
  input.status === "deleted" ? "all" : input.presence

class AdsCampaignTreeService {
  /**
   * One page of one level of the ad inventory copy (campaigns, ad sets or
   * ads of every visible network), read from our own tables: no network call.
   */
  async list(
    input: ListCampaignTreeInput & { workspaceId: string },
  ): Promise<ListCampaignTreeOutput> {
    const [networks, accountScope] = await Promise.all([
      visibleNetworksOf(input.workspaceId, input.network),
      accountScopeOf(input.workspaceId),
    ])
    if (networks.length === 0) {
      return {
        rows: [],
        total: 0,
        page: input.page,
        perPage: input.perPage,
        accounts: [],
      }
    }
    const { rows, total } = await advertisingTreeRepository.listLevel({
      workspaceId: input.workspaceId,
      level: input.level,
      parentId: input.parentId ?? null,
      search: input.q ?? null,
      networks,
      accountScope,
      adAccountKey: input.adAccountId ?? null,
      status: input.status,
      presence: presenceFor(input),
      sort: input.sort,
      direction: input.direction,
      limit: input.perPage,
      offset: (input.page - 1) * input.perPage,
    })
    const counts =
      input.level === "ad"
        ? new Map<string, TreeChildCounts>()
        : await advertisingTreeRepository.countChildren({
            workspaceId: input.workspaceId,
            level: input.level,
            parents: rows.map((row) => ({
              id: row.id,
              accountId: row.account.id,
            })),
          })
    const accounts =
      input.parentId === undefined
        ? (
            await advertisingTreeRepository.listTreeAccounts({
              workspaceId: input.workspaceId,
              networks: await visibleNetworksOf(input.workspaceId, undefined),
              accountScope,
            })
          ).map((account) => ({
            id: account.id,
            network: account.network,
            adAccountId: account.accountKey,
            name: account.name,
            currency: account.currency,
            timezone: account.timezone,
            lifecycle: account.lifecycle,
          }))
        : null
    return {
      rows: rows.map((row) => toTreeRow(row, counts.get(row.id))),
      total,
      page: input.page,
      perPage: input.perPage,
      accounts,
    }
  }
}

export const adsCampaignTreeService = new AdsCampaignTreeService()

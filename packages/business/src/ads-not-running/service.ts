import {
  advertisingSyncRepository,
  advertisingTreeRepository,
  type TreeEntityRow,
  type TreeLevel,
} from "@chatbotx.io/database/repositories"
import { accountScopeOf, visibleNetworksOf } from "../ads-campaign-tree/scope"
import { getSyncHealthState } from "../ads-sync/health"
import { notFoundException } from "../errors"
import { explainNotRunning } from "./reasons"
import type { ExplainNotRunningInput, ExplainNotRunningOutput } from "./schema"

/** The oldest `lastSeenAt` of the objects the reasons come from; null when one was never seen. */
const oldestSeenAt = (rows: readonly TreeEntityRow[]): string | null => {
  const times = rows.map((row) => row.lastSeenAt?.getTime() ?? null)
  return times.includes(null)
    ? null
    : new Date(Math.min(...(times as number[]))).toISOString()
}

class AdsNotRunningService {
  /**
   * Why one campaign, ad set or ad is not running, from our own copy of the
   * inventory (the object, the campaign and ad set above it, its ad account
   * and the account's sync state): no network call. The visibility rules are
   * the tree's: an object of a hidden network or an unselected account is not
   * found.
   */
  async explain(
    input: ExplainNotRunningInput & { workspaceId: string },
    now: Date = new Date(),
  ): Promise<ExplainNotRunningOutput> {
    const [networks, accountScope] = await Promise.all([
      visibleNetworksOf(input.workspaceId, undefined),
      accountScopeOf(input.workspaceId),
    ])
    const readOne = async (
      level: TreeLevel,
      id: string,
    ): Promise<TreeEntityRow | undefined> => {
      const { rows } = await advertisingTreeRepository.listLevel({
        workspaceId: input.workspaceId,
        level,
        parentId: null,
        search: null,
        networks,
        accountScope,
        adAccountKey: null,
        entityId: id,
        status: "any",
        presence: "all",
        sort: "name",
        direction: "asc",
        limit: 1,
        offset: 0,
      })
      return rows[0]
    }
    const row = await readOne(input.level, input.id)
    if (!row) {
      throw notFoundException("Ad object not found")
    }
    const [campaign, adSet] = await Promise.all([
      row.campaignId === null ? undefined : readOne("campaign", row.campaignId),
      row.adSetId === null ? undefined : readOne("adSet", row.adSetId),
    ])
    const ancestors: TreeEntityRow[] = [campaign, adSet].flatMap((ancestor) =>
      ancestor ? [ancestor] : [],
    )
    const [state] = await advertisingSyncRepository.listStates({
      workspaceId: input.workspaceId,
      accountIds: [row.account.id],
    })
    const { verdict, reasons } = explainNotRunning({
      network: row.network,
      now,
      node: row,
      ancestors,
      account: {
        name: row.account.name,
        lifecycle: row.account.lifecycle,
        status: row.account.status,
        providerStatus: null,
      },
      syncHealth: getSyncHealthState({ state: state ?? null, now }),
    })
    return {
      id: row.id,
      level: row.level,
      network: row.network,
      name: row.name,
      verdict,
      reasons,
      evaluatedAt: now.toISOString(),
      lastSyncedAt: oldestSeenAt([row, ...ancestors]),
    }
  }
}

export const adsNotRunningService = new AdsNotRunningService()

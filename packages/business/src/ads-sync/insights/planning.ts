import type {
  AdvertisingNetwork,
  AdvertisingSyncKind,
} from "@chatbotx.io/database/partials"
import { ADS_INVENTORY_ADAPTERS } from "../adapters"
import {
  countDailyHourlyInsightOperations,
  countDailyInsightOperations,
  countDailyOperations,
  DAILY_INSIGHT_CADENCE_TIERS,
  HOURLY_INSIGHT_CADENCE_TIERS,
  planCadenceLines,
} from "../cost-model"
import { isAdsHourlyInsightsEnabled, isAdsInsightsEnabled } from "../keys"
import {
  getConsumerCount,
  listEligibleAccounts,
  planNetworkCadences,
} from "../planning"
import { ADS_INSIGHTS_ADAPTERS } from "./adapters"

export type InsightSyncKind = Extract<
  AdvertisingSyncKind,
  "insightsDaily" | "insightsHourly"
>

type PlannedAccount = Awaited<ReturnType<typeof listEligibleAccounts>>[number]

export const insightLineIdOf = (
  accountId: string,
  kind: InsightSyncKind,
): string => `${accountId}:${kind}`

/** An operator or a probe may mark an account `hourlyInsights: unavailable`; nothing sets it by itself (a generic error proves nothing). */
const isHourlyUnavailable = (account: PlannedAccount): boolean =>
  account.capabilities.hourlyInsights === "unavailable"

/**
 * Cadence of every insight line of a workspace's accounts on one network, from
 * the budget it can count on. The class ceilings share ONE counter (a class
 * stops when the counter passes its share), so what insights may plan with is
 * its ceiling share minus what the inventory plan of the same accounts already
 * spends. Daily numbers get their floor (a weekly run) first, hourly numbers
 * only after every daily floor; then the most recently used accounts get the
 * faster cadences. A line without a cadence waits for budget; the next
 * discovery plans it again.
 */
export async function planInsightCadences(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  accounts: readonly PlannedAccount[]
}): Promise<Map<string, number | null>> {
  const { network } = input
  const adapter = ADS_INSIGHTS_ADAPTERS[network]
  const inventoryCadenceByAccountId = await planNetworkCadences(input)
  const inventoryRunOperations = ADS_INVENTORY_ADAPTERS[network].runOperations
  let inventoryOperations = 0
  for (const cadenceMinutes of inventoryCadenceByAccountId.values()) {
    if (cadenceMinutes !== null) {
      inventoryOperations += countDailyOperations(
        inventoryRunOperations,
        cadenceMinutes,
      )
    }
  }
  const insightsBudget = await adapter.insightsDailyBudget(
    input.workspaceId,
    Math.max(
      1,
      await getConsumerCount({ network, credentialId: input.credentialId }),
    ),
  )
  const isHourlyOn =
    adapter.hourlyLevel !== null && isAdsHourlyInsightsEnabled()
  const cadenceByLineId = planCadenceLines({
    dailyBudget:
      insightsBudget === null
        ? null
        : Math.max(0, insightsBudget - inventoryOperations),
    lines: input.accounts.flatMap((account) => {
      const lastUsedAt = account.lastReportRequestedAt?.getTime() ?? 0
      const dailyLine = {
        id: insightLineIdOf(account.id, "insightsDaily"),
        lastUsedAt,
        tiers: DAILY_INSIGHT_CADENCE_TIERS,
        costPerDay: (cadenceMinutes: number) =>
          countDailyInsightOperations(network, cadenceMinutes),
      }
      return isHourlyOn && !isHourlyUnavailable(account)
        ? [
            dailyLine,
            {
              id: insightLineIdOf(account.id, "insightsHourly"),
              lastUsedAt,
              tiers: HOURLY_INSIGHT_CADENCE_TIERS,
              isOptional: true,
              costPerDay: (cadenceMinutes: number) =>
                countDailyHourlyInsightOperations(network, cadenceMinutes),
            },
          ]
        : [dailyLine]
    }),
  })
  if (!isAdsInsightsEnabled()) {
    for (const lineId of cadenceByLineId.keys()) {
      cadenceByLineId.set(lineId, null)
    }
  }
  return cadenceByLineId
}

/**
 * The cadence one insight line gets after a pass, replanned against the CURRENT
 * share (like the inventory's): null when it no longer fits.
 */
export async function getCurrentInsightCadence(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  advertisingAccountId: string
  kind: InsightSyncKind
}): Promise<number | null> {
  const networkAccounts = (
    await listEligibleAccounts(input.workspaceId)
  ).filter((account) => account.network === input.network)
  const cadenceByLineId = await planInsightCadences({
    ...input,
    accounts: networkAccounts,
  })
  return (
    cadenceByLineId.get(
      insightLineIdOf(input.advertisingAccountId, input.kind),
    ) ?? null
  )
}

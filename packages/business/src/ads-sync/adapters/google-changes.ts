import type {
  InventoryAdRow,
  InventoryAdSetRow,
  InventoryCampaignRow,
} from "@chatbotx.io/database/repositories"
import {
  GOOGLE_ADS_CHANGE_STATUS_LIMIT,
  GOOGLE_ADS_LEVEL_ROW_LIMIT,
  type GoogleAdsChangeStatusRow,
  type GoogleAdsInventoryEntity,
  type GoogleAdsInventoryFilter,
  type GoogleAdsReportLevel,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { chunk } from "remeda"
import { googleActionContextOf } from "../../ads-analytics/google-reporting-access"
import {
  type ChangeReadPlan,
  countPlannedResources,
  planChangeReads,
} from "../change-feed/change-plan"
import {
  type ChangeWindow,
  splitChangeWindow,
  toLocalChangeWindow,
} from "../change-feed/change-window"
import type { ReadFailure } from "../types"
import {
  type AdmittedGoogleCall,
  loadGoogleCall,
  sendAdmittedRequest,
  stripNonDigits,
  toCampaignRow,
  toEntityRow,
} from "./google"

/** Resource names or ids one targeted query names; the query text stays short. */
const FILTER_BATCH_SIZE = 500
/** Halvings of a window whose list came back full: 2^3 = 8 pieces at most. */
const MAX_SPLIT_DEPTH = 3
/** Requests (admitted operations) one poll may spend; over it, the rest is left to a full pass. */
const MAX_REQUESTS_PER_POLL = 40
/** Distinct resources one poll may read again; over it a full pass is cheaper and simpler. */
const MAX_RESOURCES_PER_POLL = 20_000

export type ChangedInventoryRead =
  | { outcome: "failed"; failure: ReadFailure }
  | {
      outcome: "read"
      campaigns: InventoryCampaignRow[]
      adSets: InventoryAdSetRow[]
      ads: InventoryAdRow[]
      removed: { campaignKeys: string[]; adSetKeys: string[]; adKeys: string[] }
      /** Changed resources the window named (0 = nothing changed). */
      changedCount: number
      /** Part of the window could not be applied exactly (a cut list, a spent budget of requests): a full pass must cover it. */
      needsReconcile: boolean
      /** Operations this poll spent (change lists plus targeted reads). */
      requestCount: number
    }

type EntityFailure = { failure: ReadFailure }

type ChangeReaderInput = {
  currency: string | null
  timeZone: string
  heartbeat: () => Promise<void>
}

/** One poll's reads: every request is admitted one by one; the first failure ends the poll. */
function createChangeReader(
  call: AdmittedGoogleCall,
  input: ChangeReaderInput,
) {
  /** Read by the caller once the poll is over. */
  const tally = { requestCount: 0, needsReconcile: false, entityCount: 0 }

  const isOutOfRequests = (): boolean => {
    if (tally.requestCount >= MAX_REQUESTS_PER_POLL) {
      tally.needsReconcile = true
      return true
    }
    return false
  }

  /** What descendants add counts too: past the bound the rest is left to a full pass. */
  const isOverEntityBound = (): boolean => {
    if (tally.entityCount >= MAX_RESOURCES_PER_POLL) {
      tally.needsReconcile = true
      return true
    }
    return false
  }

  const readChangeStatus = async (window: ChangeWindow) => {
    const localWindow = toLocalChangeWindow(window, input.timeZone)
    if (!localWindow) {
      // Checked before the poll; an unknown zone here is a window nobody can ask.
      tally.needsReconcile = true
      return { value: [] }
    }
    tally.requestCount += 1
    return await sendAdmittedRequest(
      call,
      "accelerated",
      input.heartbeat,
      async () =>
        integrationGoogleAds.runAction("getChangeStatus", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            ...localWindow,
          },
        }),
    )
  }

  const collectInto = async (
    rows: GoogleAdsChangeStatusRow[],
    window: ChangeWindow,
    depth: number,
  ): Promise<ReadFailure | null> => {
    if (isOutOfRequests()) {
      return null
    }
    const read = await readChangeStatus(window)
    if ("failure" in read) {
      return read.failure
    }
    if (read.value.length < GOOGLE_ADS_CHANGE_STATUS_LIMIT) {
      rows.push(...read.value)
      return null
    }
    const halves = depth < MAX_SPLIT_DEPTH ? splitChangeWindow(window) : null
    if (!halves) {
      // Still full at the finest cut: keep what came, and a full pass covers the rest.
      tally.needsReconcile = true
      rows.push(...read.value)
      return null
    }
    for (const half of halves) {
      const failure = await collectInto(rows, half, depth + 1)
      if (failure) {
        return failure
      }
    }
    return null
  }

  return {
    tally,

    /** Change rows of a window, halving it while a list comes back full. A failure stops the poll. */
    async collectChangeRows(
      window: ChangeWindow,
    ): Promise<{ rows: GoogleAdsChangeStatusRow[] } | EntityFailure> {
      const rows: GoogleAdsChangeStatusRow[] = []
      const failure = await collectInto(rows, window, 0)
      return failure ? { failure } : { rows }
    },

    /** The entities of a level that match each batch of `values`; more rows than the bound is a cut list for a full pass. */
    async readEntities(
      level: GoogleAdsReportLevel,
      by: GoogleAdsInventoryFilter["by"],
      values: ReadonlySet<string>,
    ): Promise<GoogleAdsInventoryEntity[] | EntityFailure> {
      const entities: GoogleAdsInventoryEntity[] = []
      for (const batch of chunk([...values], FILTER_BATCH_SIZE)) {
        if (isOutOfRequests() || isOverEntityBound()) {
          return entities
        }
        tally.requestCount += 1
        const read = await sendAdmittedRequest(
          call,
          "accelerated",
          input.heartbeat,
          async () =>
            integrationGoogleAds.runAction("getInventoryEntitiesWhere", {
              ctx: await googleActionContextOf(call),
              props: {
                developerToken: call.token.developerToken,
                customerId: call.integration.customerId,
                level,
                filter: { by, values: batch },
              },
            }),
        )
        if ("failure" in read) {
          return { failure: read.failure }
        }
        if (read.value.length > GOOGLE_ADS_LEVEL_ROW_LIMIT) {
          tally.needsReconcile = true
        }
        entities.push(...read.value.slice(0, GOOGLE_ADS_LEVEL_ROW_LIMIT))
        tally.entityCount += Math.min(
          read.value.length,
          GOOGLE_ADS_LEVEL_ROW_LIMIT,
        )
      }
      return entities
    },
  }
}

type ChangeReader = ReturnType<typeof createChangeReader>

const isFailure = (
  result: GoogleAdsInventoryEntity[] | EntityFailure,
): result is EntityFailure => "failure" in result

const keyed = (entities: GoogleAdsInventoryEntity[]) =>
  new Map(entities.map((entity) => [entity.id, entity]))

/**
 * What changed in `window` and the current rows of everything that depends on
 * it. Change rows only name resources; each resource's data comes from a
 * targeted query admitted like any other read (class `accelerated`).
 */
export async function readChangedInventory(input: {
  workspaceId: string
  credentialId: string
  accountKey: string
  currency: string | null
  timeZone: string
  window: ChangeWindow
  heartbeat: () => Promise<void>
}): Promise<ChangedInventoryRead> {
  const loadedCall = await loadGoogleCall(input.workspaceId)
  if ("failure" in loadedCall) {
    return { outcome: "failed", failure: loadedCall.failure }
  }
  const call = { ...loadedCall.call, credentialId: input.credentialId }
  // The connection reads ONE customer: another account's poll must not write under this one.
  if (
    stripNonDigits(call.integration.customerId) !==
    stripNonDigits(input.accountKey)
  ) {
    return { outcome: "failed", failure: { category: "permission" } }
  }
  const reader = createChangeReader(call, input)
  const changeRows = await reader.collectChangeRows(input.window)
  if ("failure" in changeRows) {
    return { outcome: "failed", failure: changeRows.failure }
  }
  const plan = planChangeReads(changeRows.rows)
  const changedCount = countPlannedResources(plan) + countRemoved(plan)
  const removed = {
    campaignKeys: [...plan.removed.campaignKeys],
    adSetKeys: [...plan.removed.adSetKeys],
    adKeys: [...plan.removed.adKeys],
  }
  const result = (
    entities: Partial<{
      campaigns: InventoryCampaignRow[]
      adSets: InventoryAdSetRow[]
      ads: InventoryAdRow[]
    }>,
  ): ChangedInventoryRead => ({
    outcome: "read",
    campaigns: entities.campaigns ?? [],
    adSets: entities.adSets ?? [],
    ads: entities.ads ?? [],
    removed,
    changedCount,
    needsReconcile: reader.tally.needsReconcile,
    requestCount: reader.tally.requestCount,
  })
  if (changedCount === 0) {
    return result({})
  }
  if (countPlannedResources(plan) > MAX_RESOURCES_PER_POLL) {
    reader.tally.needsReconcile = true
    return result({})
  }
  const rereadEntities = await rereadPlannedEntities(reader, plan)
  if ("failure" in rereadEntities) {
    return { outcome: "failed", failure: rereadEntities.failure }
  }
  if (hasMissingResources(plan, rereadEntities)) {
    // Absence proves nothing (it may be removed since, or not visible yet): a full pass settles it.
    reader.tally.needsReconcile = true
  }
  return result({
    campaigns: [...rereadEntities.campaigns.values()].map((entity) =>
      toCampaignRow(entity, input.currency),
    ),
    adSets: [...rereadEntities.adGroups.values()].map(
      (entity): InventoryAdSetRow => ({
        ...toEntityRow(entity),
        campaignKey: entity.campaignId,
      }),
    ),
    ads: [...rereadEntities.ads.values()].map(
      (entity): InventoryAdRow => ({
        ...toEntityRow(entity),
        campaignKey: entity.campaignId,
        adSetKey: entity.adGroupId ?? "",
        creativeKey: entity.adId,
        aliasKeys: [],
      }),
    ),
  })
}

const AD_NAME_KEY = /\/adGroupAds\/(.+)$/

/**
 * True when a resource the window named as added or changed did not come back
 * from its targeted read. A resource Google reported REMOVED is not expected.
 */
function hasMissingResources(
  plan: ChangeReadPlan,
  found: {
    campaigns: Map<string, unknown>
    adGroups: Map<string, unknown>
    ads: Map<string, unknown>
  },
): boolean {
  const expectedAdKeys = [...plan.adResourceNames].flatMap(
    (name) => AD_NAME_KEY.exec(name)?.[1] ?? [],
  )
  const expectedAdGroupIds = [
    ...plan.adGroupIdsWithAds,
    ...plan.adGroupIdsAlone,
  ].filter((id) => !plan.removed.adSetKeys.has(id))
  const expectedCampaignIds = [
    ...plan.campaignIdsWithDescendants,
    ...plan.campaignIdsAlone,
  ].filter((id) => !plan.removed.campaignKeys.has(id))
  return (
    expectedAdKeys.some((key) => !found.ads.has(key)) ||
    expectedAdGroupIds.some((id) => !found.adGroups.has(id)) ||
    expectedCampaignIds.some((id) => !found.campaigns.has(id))
  )
}

const countRemoved = (plan: ChangeReadPlan): number =>
  plan.removed.campaignKeys.size +
  plan.removed.adSetKeys.size +
  plan.removed.adKeys.size

/** Ads, then ad groups, then campaigns: a child read names the parents it needs. */
async function rereadPlannedEntities(
  reader: ChangeReader,
  plan: ChangeReadPlan,
): Promise<
  | EntityFailure
  | {
      campaigns: Map<string, GoogleAdsInventoryEntity>
      adGroups: Map<string, GoogleAdsInventoryEntity>
      ads: Map<string, GoogleAdsInventoryEntity>
    }
> {
  const ads = new Map<string, GoogleAdsInventoryEntity>()
  const adGroups = new Map<string, GoogleAdsInventoryEntity>()
  // Campaigns an ad or ad group of THIS window names: read alone, they are parents.
  const parentCampaignIds = new Set(plan.campaignIdsAlone)
  const adReads = [
    ["campaignId", plan.campaignIdsWithDescendants],
    ["adGroupId", plan.adGroupIdsWithAds],
    ["resourceName", plan.adResourceNames],
  ] as const
  for (const [by, values] of adReads) {
    const entities = await reader.readEntities("ad", by, values)
    if (isFailure(entities)) {
      return entities
    }
    for (const [key, entity] of keyed(entities)) {
      ads.set(key, entity)
      if (by !== "campaignId") {
        parentCampaignIds.add(entity.campaignId)
      }
    }
  }
  const adGroupReads = [
    ["campaignId", plan.campaignIdsWithDescendants],
    [
      "adGroupId",
      new Set([...plan.adGroupIdsWithAds, ...plan.adGroupIdsAlone]),
    ],
  ] as const
  for (const [by, values] of adGroupReads) {
    const entities = await reader.readEntities("adGroup", by, values)
    if (isFailure(entities)) {
      return entities
    }
    for (const [key, entity] of keyed(entities)) {
      adGroups.set(key, entity)
      if (by !== "campaignId") {
        parentCampaignIds.add(entity.campaignId)
      }
    }
  }
  const campaigns = new Map<string, GoogleAdsInventoryEntity>()
  const campaignReads = [
    [
      "campaignId",
      new Set([...plan.campaignIdsWithDescendants, ...parentCampaignIds]),
    ],
    ["campaignBudget", plan.budgetResourceNames],
  ] as const
  for (const [by, values] of campaignReads) {
    const entities = await reader.readEntities("campaign", by, values)
    if (isFailure(entities)) {
      return entities
    }
    for (const [key, entity] of keyed(entities)) {
      campaigns.set(key, entity)
    }
  }
  return { campaigns, adGroups, ads }
}

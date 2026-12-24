import {
  isTiktokAdsEntityId,
  listAdGroupsPage,
  listAdsPage,
  listCampaignsPage,
  type TiktokAd,
} from "@chatbotx.io/integration-tiktok-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { mutationGenerationsOf } from "../ads-analytics/mutation-generation"
import {
  readAllTiktokPages,
  type TiktokCall,
  type TiktokReadOutcome,
  type TiktokReportingAccess,
  tiktokReportingAccessOf,
} from "../ads-analytics/tiktok-reporting-access"
import { logger } from "../logger"
import { getOrRevalidate } from "../swr-cache"
import { ReadFailureError } from "./read-failure"
import { codeOfReportFailure, type RefusedCode } from "./refusal"

// Which TikTok objects the workspace's connection owns, for `ads.updateEntityStatus`
// and `ads.getEntityRecommendations`. Built from the official v1.3 docs (cited
// in `integrations/tiktok-ads/src/apis/entity-management.ts`); docs only, not
// checked on a real account.

/** The level inventory lives as long as Meta's and Google's (10 minutes), keyed by the advertisers' mutation generations. */
const INVENTORY_TTL_SECONDS = 10 * 60

/** What the docs call an Upgraded Smart+ object: it has its own `/smart_plus/` status endpoints. */
const SMART_PLUS_TYPES: ReadonlySet<string> = new Set([
  "UPGRADED_SMART_PLUS",
  "UPGRADED_SMART_PLUS_CREATIVE",
])

/**
 * Which endpoint family an object's `campaign_automation_type` goes to:
 * `false` an ordinary (`MANUAL`) object, `true` an Upgraded Smart+ one, null
 * anything else. A legacy `SMART_PLUS` campaign (to be deprecated, its own
 * `/campaign/spc/` endpoints) and a type TikTok did not send are refused with
 * `notSupported`, never sent to the endpoint of another family: the docs do
 * not say what the ordinary status endpoints do with them.
 */
function smartPlusOf(automationType: string | null): boolean | null {
  if (automationType === "MANUAL") {
    return false
  }
  return automationType !== null && SMART_PLUS_TYPES.has(automationType)
    ? true
    : null
}

/** One listed object: its owner, its endpoint family and the id the status endpoint takes. */
export type TiktokInventoryEntry = {
  /** The id the report shows (an ad: `ad_id_v2`, or `smart_plus_ad_id` for an Upgraded Smart+ ad). */
  id: string
  advertiserId: string
  /** Null: not supported (legacy Smart+, or no automation type). */
  smartPlus: boolean | null
  /** The id sent to the status endpoint (an ordinary ad: its `ad_id`). */
  writeId: string
}

/** An ad's entry: an Upgraded Smart+ ad is its `smart_plus_ad_id`, any other is its `ad_id_v2` (else `ad_id`). */
function adEntryOf(advertiserId: string, ad: TiktokAd): TiktokInventoryEntry {
  if (ad.smartPlusAdId !== null) {
    return {
      id: ad.smartPlusAdId,
      advertiserId,
      smartPlus: true,
      writeId: ad.smartPlusAdId,
    }
  }
  return {
    id: ad.adIdV2 ?? ad.adId,
    advertiserId,
    smartPlus: smartPlusOf(ad.automationType),
    writeId: ad.adId,
  }
}

/** Every object of the level of one advertiser, every page counted. */
async function readAdvertiserInventory(
  call: TiktokCall,
  level: AdsLevel,
): Promise<TiktokReadOutcome<TiktokInventoryEntry[]>> {
  const { advertiserId } = call
  if (level === "ad") {
    const ads = await readAllTiktokPages(call, "ad/get", (token, page) =>
      listAdsPage(token, advertiserId, page),
    )
    return "failure" in ads
      ? ads
      : { value: ads.value.map((ad) => adEntryOf(advertiserId, ad)) }
  }
  const read =
    level === "campaign"
      ? await readAllTiktokPages(call, "campaign/get", (token, page) =>
          listCampaignsPage(token, advertiserId, page),
        )
      : await readAllTiktokPages(call, "adgroup/get", (token, page) =>
          listAdGroupsPage(token, advertiserId, page),
        )
  if ("failure" in read) {
    return read
  }
  return {
    value: read.value.map((entity) => ({
      id: entity.id,
      advertiserId,
      smartPlus: smartPlusOf(entity.automationType),
      writeId: entity.id,
    })),
  }
}

/**
 * The objects of every advertiser of the connection at the level, cached 10
 * minutes under the advertisers' mutation generations (our own writes move
 * them); on a miss one counted listing per advertiser. An advertiser that
 * cannot be read fails the whole read: an id could be its.
 */
async function readInventory(
  workspaceId: string,
  access: TiktokReportingAccess,
  level: AdsLevel,
): Promise<TiktokReadOutcome<TiktokInventoryEntry[]>> {
  const advertiserIds = access.integration.advertisers.map(
    (advertiser) => advertiser.advertiserId,
  )
  const generations = await mutationGenerationsOf("tiktok", advertiserIds)
  try {
    const entries = await getOrRevalidate<TiktokInventoryEntry[]>({
      key: `ads:tiktok:inventory:${level}:${workspaceId}:${access.integration.id}:${access.integration.updatedAt.toISOString()}:a${advertiserIds.join(",")}:g${generations.join(",")}`,
      ttlSeconds: INVENTORY_TTL_SECONDS,
      staleAfterSeconds: INVENTORY_TTL_SECONDS,
      fetch: async () => {
        const all: TiktokInventoryEntry[] = []
        for (const advertiserId of advertiserIds) {
          const read = await readAdvertiserInventory(
            { access, advertiserId },
            level,
          )
          if ("failure" in read) {
            throw new ReadFailureError(read.failure)
          }
          all.push(...read.value)
        }
        return all
      },
    })
    return { value: entries }
  } catch (err) {
    if (err instanceof ReadFailureError) {
      return { failure: err.failure }
    }
    logger.warn({ err, level }, "TikTok Ads inventory unreadable")
    return { failure: { state: "unavailable", reason: "providerUnavailable" } }
  }
}

/** An id proven to be the connection's, with where and how to reach it. */
export type TiktokOwned = TiktokInventoryEntry & { smartPlus: boolean }

export type TiktokResolution = {
  /** Every id that was refused, with why; nothing was sent for them. */
  refused: Map<string, RefusedCode>
  /** The ids proven to be the connection's at the level, in the request's order. */
  owned: TiktokOwned[]
  /** The connection and its token; null when nothing is owned. */
  access: TiktokReportingAccess | null
}

const refuseAll = (
  refused: Map<string, RefusedCode>,
  ids: readonly string[],
  code: RefusedCode,
): TiktokResolution => {
  for (const id of ids) {
    refused.set(id, code)
  }
  return { refused, owned: [], access: null }
}

/**
 * Each id resolved to one advertiser of the workspace's TikTok Ads connection
 * and to the level, from the level's inventory. The caller names no
 * advertiser, and no id is read on its own to learn its owner. A malformed id
 * is refused before anything is read; an id missing from the inventory is
 * `notFound`; a legacy Smart+ object is `notSupported`. Nothing is written here.
 */
export async function resolveTiktokEntities(input: {
  workspaceId: string
  level: AdsLevel
  ids: readonly string[]
}): Promise<TiktokResolution> {
  const refused = new Map<string, RefusedCode>()
  const valid: string[] = []
  // A repeated id is resolved (and later written) once.
  for (const id of new Set(input.ids)) {
    if (isTiktokAdsEntityId(id)) {
      valid.push(id)
    } else {
      refused.set(id, { code: "invalidId" })
    }
  }
  if (valid.length === 0) {
    return { refused, owned: [], access: null }
  }
  const opened = await tiktokReportingAccessOf(input.workspaceId)
  if ("failure" in opened) {
    return refuseAll(refused, valid, codeOfReportFailure(opened.failure))
  }
  const { access } = opened
  const inventory = await readInventory(input.workspaceId, access, input.level)
  if ("failure" in inventory) {
    const failure = codeOfReportFailure(inventory.failure)
    return refuseAll(
      refused,
      valid,
      failure.code === "providerUnavailable"
        ? { code: "inventoryUnavailable" }
        : failure,
    )
  }
  const listed = new Map<string, TiktokInventoryEntry>()
  for (const entry of inventory.value) {
    if (!listed.has(entry.id)) {
      listed.set(entry.id, entry)
    }
  }
  const owned: TiktokOwned[] = []
  for (const id of valid) {
    const entry = listed.get(id)
    if (!entry) {
      refused.set(id, { code: "notFound" })
    } else if (entry.smartPlus === null) {
      refused.set(id, { code: "notSupported" })
    } else {
      owned.push({ ...entry, smartPlus: entry.smartPlus })
    }
  }
  return { refused, owned, access: owned.length > 0 ? access : null }
}

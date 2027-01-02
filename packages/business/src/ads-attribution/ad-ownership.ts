import {
  type AdOwnership,
  adsAdOwnershipRepository,
  canonicalAdOwnership,
} from "@chatbotx.io/database/repositories/ads-ad-ownership"
import type { AdAccountSelection } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { distributedStore } from "@chatbotx.io/redis"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { logger } from "../logger"
import type { NetworkData } from "./attributed-ads-network"

/**
 * The ad -> ad account pairs of the ad inventory a report already read: every
 * Meta ad of the read accounts, every TikTok ad with each id a click on it can
 * carry (its creatives' ids included). Nothing is fetched here.
 */
export const adOwnershipOf = (
  network: Pick<NetworkData, "metaAds" | "tiktokAdRefs">,
): AdOwnership[] => [
  ...network.metaAds.map(
    (ad): AdOwnership => ({
      network: "meta",
      adKey: ad.adId,
      adAccountId: ad.adAccountId,
      campaignId: ad.campaignId,
    }),
  ),
  ...network.tiktokAdRefs.flatMap((ref) =>
    [...new Set([ref.id, ...ref.clickedIds])].map(
      (adKey): AdOwnership => ({
        network: "tiktok",
        adKey,
        adAccountId: ref.adAccountId,
        campaignId: ref.campaignId,
      }),
    ),
  ),
]

/** How long a recorded ownership list is remembered. */
const RECORDED_TTL_SECONDS = 60 * 60

/**
 * One completion marker per workspace, network, chosen accounts and exact
 * ownership list (the canonical list the upsert writes). The list, not the
 * snapshot's `dataAsOf`, is the identity: `dataAsOf` is the oldest of several
 * snapshots, so an inventory that gained ads can keep it. A new namespace
 * (`done:v2`) so a claim of the earlier version (taken before its write, maybe
 * abandoned) can never stand in for a finished write.
 */
const recordedKeyOf = async (input: {
  workspaceId: string
  selection: AdAccountSelection
  ads: readonly AdOwnership[]
}): Promise<string> =>
  `ads:ad-ownership:done:v2:${await sha256Hex(
    JSON.stringify([
      input.workspaceId,
      input.selection.network,
      [...input.selection.adAccountIds].sort(),
      input.ads.map((ad) => [ad.adKey, ad.adAccountId, ad.campaignId]),
    ]),
  )}`

/** A Redis failure only costs a repeated (idempotent) write: read it as "not recorded". */
const isRecorded = async (
  key: string,
  workspaceId: string,
): Promise<boolean> => {
  try {
    return await distributedStore.exists(key)
  } catch (err) {
    logger.warn({ err, workspaceId }, "ads ad ownership marker read failed")
    return false
  }
}

/**
 * Remembers which account each listed ad is in, so the workspace's ad account
 * selection can filter our facts in SQL. Called after the inventory read and
 * before the fact reads of the same report, and it returns only once every
 * listed ad has its row: a fact whose ad has no row stays hidden under a
 * selection, so a report that read facts early would show lower numbers (and
 * export them). Only a network with an explicit selection is recorded (no
 * selection: nothing reads ownership).
 *
 * The completion marker is written after the write, never before. A caller
 * that finds it skips the write; one that does not runs its own awaited
 * idempotent upsert (an unchanged row is not rewritten), so concurrent reports
 * each wait for their own write and none reads facts early. A failed write is
 * logged and rethrown: the report fails instead of reading facts against
 * partial ownership, and no marker is left, so the next call retries. A Redis
 * failure is never fatal: a failed marker read means "write", a failed marker
 * write after a finished upsert is logged.
 */
export async function recordAdOwnership(input: {
  workspaceId: string
  network: Pick<NetworkData, "metaAds" | "tiktokAdRefs" | "coverage">
  selections: readonly AdAccountSelection[]
}): Promise<void> {
  const { workspaceId } = input
  const all = adOwnershipOf(input.network)
  for (const selection of input.selections) {
    const ads = canonicalAdOwnership(
      all.filter((ad) => ad.network === selection.network),
    )
    if (ads.length === 0) {
      continue
    }
    const key = await recordedKeyOf({ workspaceId, selection, ads })
    if (await isRecorded(key, workspaceId)) {
      continue
    }
    try {
      await adsAdOwnershipRepository.upsertMany({ workspaceId, ads })
    } catch (err) {
      logger.error({ err, workspaceId }, "ads ad ownership upsert failed")
      throw err
    }
    try {
      await distributedStore.put(key, "1", RECORDED_TTL_SECONDS)
    } catch (err) {
      logger.warn({ err, workspaceId }, "ads ad ownership marker write failed")
    }
  }
}

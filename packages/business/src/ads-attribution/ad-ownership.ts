import {
  type AdOwnership,
  adsAdOwnershipRepository,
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

/** How long a recorded snapshot is remembered: well past a snapshot's own freshness, and its `dataAsOf` is in the key. */
const RECORDED_TTL_SECONDS = 60 * 60

/** One claim per workspace, network, chosen accounts and snapshot build (`dataAsOf` changes with every build). */
const recordedKeyOf = async (input: {
  workspaceId: string
  selection: AdAccountSelection
  dataAsOf: string
}): Promise<string> =>
  `ads:ad-ownership:${await sha256Hex(
    JSON.stringify([
      input.workspaceId,
      input.selection.network,
      [...input.selection.adAccountIds].sort(),
      input.dataAsOf,
    ]),
  )}`

/**
 * Remembers which account each listed ad is in, so the workspace's ad account
 * selection can filter our facts in SQL. Called after the inventory read and
 * before the fact reads of the same report. Only a network with an explicit
 * selection is recorded (no selection: nothing reads ownership), and only once
 * per snapshot build: a report served from a cached snapshot finds its claim
 * and writes nothing. A changed selection is a new key, so the first report
 * after it records. A failed write is logged, never thrown, and gives the claim
 * back so the next read retries; a fact whose ad has no row stays hidden under
 * a selection (it never widens).
 */
export async function recordAdOwnership(input: {
  workspaceId: string
  network: Pick<NetworkData, "metaAds" | "tiktokAdRefs" | "coverage">
  selections: readonly AdAccountSelection[]
}): Promise<void> {
  const { workspaceId } = input
  const all = adOwnershipOf(input.network)
  for (const selection of input.selections) {
    const dataAsOf = input.network.coverage.find(
      (entry) => entry.network === selection.network,
    )?.dataAsOf
    const ads = all.filter((ad) => ad.network === selection.network)
    if (!dataAsOf || ads.length === 0) {
      continue
    }
    const key = await recordedKeyOf({ workspaceId, selection, dataAsOf })
    try {
      if (!(await distributedStore.claimKey(key, "1", RECORDED_TTL_SECONDS))) {
        continue
      }
      try {
        await adsAdOwnershipRepository.upsertMany({ workspaceId, ads })
      } catch (err) {
        await distributedStore.releaseKeyIfOwner(key, "1")
        throw err
      }
    } catch (err) {
      logger.error({ err, workspaceId }, "ads ad ownership upsert failed")
    }
  }
}

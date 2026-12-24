import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * The mutation generation of a network ad account: a counter our own status
 * writes move (`ads.updateEntityStatus`), part of every cache key that holds
 * that account's statuses (the inventory reads and the report snapshots).
 * A write moves it before it is sent and again after its read-back, so an
 * inventory read or a snapshot build that began before the write finished is
 * stored under an obsolete key and never served again: a refresh, an older
 * snapshot id, a stale fallback or a racing build cannot bring back the old
 * status. Shared by every workspace that reads the account (the key holds no
 * workspace): a write in one workspace is seen by the others.
 *
 * The counter lives longer than anything keyed by it (inventory 10 min,
 * snapshots at most 2 h), so when it expires and starts again at 0 no entry
 * of an earlier 0 is still stored. A Redis failure reads as a fresh random
 * value: that read misses every cache instead of serving one.
 */
const GENERATION_TTL_SECONDS = 24 * 60 * 60

const generationKey = (
  network: ContactActivityAdProvider,
  adAccountId: string,
): string => `ads:mutation-gen:${network}:${adAccountId}`

/** The account's current generation, as a cache-key part. */
export async function mutationGenerationOf(
  network: ContactActivityAdProvider,
  adAccountId: string,
): Promise<string> {
  try {
    const value = await distributedStore.getNumber(
      generationKey(network, adAccountId),
    )
    return String(value ?? 0)
  } catch (err) {
    logger.warn(
      { err, network, adAccountId },
      "Ads mutation generation unreadable; reading without cache",
    )
    return `unread:${crypto.randomUUID()}`
  }
}

/** The generations of several accounts, in the given order. */
export const mutationGenerationsOf = (
  network: ContactActivityAdProvider,
  adAccountIds: readonly string[],
): Promise<string[]> =>
  Promise.all(adAccountIds.map((id) => mutationGenerationOf(network, id)))

/**
 * Moves the account's generation. Throws when Redis cannot: a caller about to
 * write must not write without it (the caches would keep the old status).
 */
export async function bumpMutationGeneration(
  network: ContactActivityAdProvider,
  adAccountId: string,
): Promise<void> {
  await distributedStore.incrWithWindow(
    generationKey(network, adAccountId),
    GENERATION_TTL_SECONDS,
  )
}

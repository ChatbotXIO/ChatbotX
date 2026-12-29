import { advertisingNetworks } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import type { AdsNetwork } from "../ads-analytics/network-adapter"
import { adsSyncService } from "../ads-sync/service"
import { logger } from "../logger"

/** One refresh per ad account in this window, however many writes it saw: the same as the manual sync's cooldown. */
export const REFRESH_AFTER_WRITE_COOLDOWN_SECONDS = 5 * 60

/**
 * Asks for a pass over the account after a write, so the inventory catches up
 * on everything the write did not read back. Coalesced per account (the first
 * write in the window asks, the others join it) and best effort: a refusal
 * (running, cooldown, not syncable, sync switched off) or a Redis failure is
 * logged and never touches the write's answer. The pass itself is the sync's:
 * budgeted, admitted and fenced like any other.
 */
export async function refreshAccountAfterWrite(input: {
  workspaceId: string
  network: AdsNetwork
  adAccountKey: string
}): Promise<void> {
  const syncNetwork = advertisingNetworks.safeParse(input.network)
  if (!syncNetwork.success) {
    return
  }
  try {
    const first = await distributedStore.claimKey(
      `ads:refresh-after-write:${input.workspaceId}:${input.network}:${input.adAccountKey}`,
      globalThis.crypto.randomUUID(),
      REFRESH_AFTER_WRITE_COOLDOWN_SECONDS,
    )
    if (!first) {
      return
    }
    await adsSyncService.requestSync({
      workspaceId: input.workspaceId,
      network: syncNetwork.data,
      adAccountId: input.adAccountKey,
      requestedBy: null,
    })
  } catch (err) {
    logger.info(
      { err, workspaceId: input.workspaceId, network: input.network },
      "Ads write: refresh of the account not queued",
    )
  }
}

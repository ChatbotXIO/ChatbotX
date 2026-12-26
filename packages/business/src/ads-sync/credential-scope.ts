import type {
  AdvertisingNetwork,
  CredentialType,
} from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/** The credential each network connects and reads with (the adapters' `credentialType`). */
export const SYNC_CREDENTIAL_TYPE_BY_NETWORK: Readonly<
  Record<AdvertisingNetwork, CredentialType>
> = {
  meta: "messenger",
  google: "googleAds",
  tiktok: "tiktokAds",
}

/** The workspaces that share one effective credential of a network share its budget. */
export type CredentialScope = {
  network: AdvertisingNetwork
  credentialId: string
}

export const consumerCountKeyOf = (scope: CredentialScope): string =>
  `ads:sync:consumers:${scope.network}:${scope.credentialId}`

/**
 * Drops the stored counts of credentials whose consumers just changed (an
 * account moved from one credential to another): the next planner refills
 * each from the database instead of reading a count up to three minutes old.
 */
export async function forgetConsumerCounts(
  scopes: readonly CredentialScope[],
): Promise<void> {
  if (scopes.length === 0) {
    return
  }
  try {
    await distributedStore.delete(scopes.map(consumerCountKeyOf))
  } catch (err) {
    logger.warn({ err }, "Ads sync consumer counts could not be dropped")
  }
}

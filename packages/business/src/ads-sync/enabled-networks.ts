import {
  type AdvertisingNetwork,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { platformCredentialService } from "../platform-credential/service"
import { ADS_INVENTORY_ADAPTERS } from "./adapters"
import { isAdsSyncEnabled } from "./keys"

/** Per network the workspace syncs, the effective credential row it reads with. */
export type SyncCredentialByNetwork = ReadonlyMap<AdvertisingNetwork, string>

/**
 * The credential each network of the workspace resolves the way its connect
 * and report paths do (its credential owner's own one, else the platform one),
 * kill switch aside: null where there is none.
 */
export async function resolveCredentialIds(
  workspaceId: string,
): Promise<Map<AdvertisingNetwork, string | null>> {
  const ownerId = await resolveCredentialOwnerIdForWorkspace(workspaceId)
  const networks = advertisingNetworks.options
  const credentialIds = await Promise.all(
    networks.map((network) =>
      platformCredentialService.resolveEffectiveCredentialId({
        ownerId,
        type: ADS_INVENTORY_ADAPTERS[network].credentialType,
      }),
    ),
  )
  return new Map(
    networks.map((network, index) => [network, credentialIds[index] ?? null]),
  )
}

/**
 * The networks a workspace syncs, each with its effective credential: the kill
 * switch is on and the workspace resolves the network's credential. Workspaces
 * share a network's budget only when they share this credential.
 */
export async function resolveSyncCredentials(
  workspaceId: string,
): Promise<SyncCredentialByNetwork> {
  if (!isAdsSyncEnabled()) {
    return new Map()
  }
  const syncCredentials = new Map<AdvertisingNetwork, string>()
  for (const [network, credentialId] of await resolveCredentialIds(
    workspaceId,
  )) {
    if (credentialId) {
      syncCredentials.set(network, credentialId)
    }
  }
  return syncCredentials
}

export async function listEnabledNetworksForWorkspace(
  workspaceId: string,
): Promise<AdvertisingNetwork[]> {
  return [...(await resolveSyncCredentials(workspaceId)).keys()]
}

export async function isNetworkSyncEnabledForWorkspace(
  workspaceId: string,
  network: AdvertisingNetwork,
): Promise<boolean> {
  return (await resolveSyncCredentials(workspaceId)).has(network)
}

/** The networks some workspace may sync: a credential of the network exists anywhere (the scanner's cheap fleet-wide filter). */
export async function listNetworksConfiguredAnywhere(): Promise<
  AdvertisingNetwork[]
> {
  if (!isAdsSyncEnabled()) {
    return []
  }
  const networks = advertisingNetworks.options
  const configured = await Promise.all(
    networks.map((network) =>
      platformCredentialService.hasAnyCredential(
        ADS_INVENTORY_ADAPTERS[network].credentialType,
      ),
    ),
  )
  return networks.filter((_, index) => configured[index])
}

import type {
  AdvertisingNetwork,
  CredentialType,
} from "@chatbotx.io/database/partials"
import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import {
  type CredentialScope,
  forgetConsumerCounts,
  SYNC_CREDENTIAL_TYPE_BY_NETWORK,
} from "./credential-scope"
import { requestRediscoveryAfterChange } from "./rediscovery"

const RECONCILE_BATCH_SIZE = 1000
/** A credential change is applied inline up to this many batches; the hourly sweep continues the rest. */
const MAX_INLINE_BATCHES = 10

const networkOfCredentialType = (
  type: CredentialType,
): AdvertisingNetwork | undefined =>
  (
    Object.entries(SYNC_CREDENTIAL_TYPE_BY_NETWORK) as [
      AdvertisingNetwork,
      CredentialType,
    ][]
  ).find(([, credentialType]) => credentialType === type)?.[0]

/**
 * One batch of {@link reconcileSyncCredentials}: moves the accounts, drops
 * the consumer counts of the credentials they left and joined (the next plan
 * splits each budget among the workspaces that really share it), and asks a
 * new plan for the workspaces with an account that waits with no cadence (an
 * inventory pass never replans those). Returns how many accounts moved.
 */
async function reconcileBatch(input: {
  network: AdvertisingNetwork
  credentialOwnerId: string | null
}): Promise<number> {
  const moved = await advertisingInventoryRepository.reconcileCredentials({
    network: input.network,
    credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK[input.network],
    credentialOwnerId: input.credentialOwnerId,
    limit: RECONCILE_BATCH_SIZE,
  })
  if (moved.length === 0) {
    return 0
  }
  const touchedCredentialIds = new Set(
    moved.flatMap((row) =>
      [row.previousCredentialId, row.credentialId].filter(
        (credentialId): credentialId is string => credentialId !== null,
      ),
    ),
  )
  await forgetConsumerCounts(
    [...touchedCredentialIds].map(
      (credentialId): CredentialScope => ({
        network: input.network,
        credentialId,
      }),
    ),
  )
  const unplannedWorkspaceIds = new Set(
    moved.filter((row) => row.isUnplanned).map((row) => row.workspaceId),
  )
  for (const workspaceId of unplannedWorkspaceIds) {
    await requestRediscoveryAfterChange(workspaceId)
  }
  return moved.length
}

/**
 * Brings the stored `credentialId` of a network's synced accounts in line
 * with the credential each workspace resolves now, in bounded batches, for as
 * long as batches move accounts and at most `maxBatches`. Rows another
 * transaction holds are skipped and anything past the cap is left: the hourly
 * maintenance sweep (`credentialOwnerId: null`) runs this again until nothing
 * differs, so a credential change always converges. Returns how many moved.
 */
export async function reconcileSyncCredentials(input: {
  network: AdvertisingNetwork
  credentialOwnerId: string | null
  maxBatches: number
}): Promise<number> {
  let movedCount = 0
  for (let batch = 0; batch < input.maxBatches; batch += 1) {
    const moved = await reconcileBatch(input)
    movedCount += moved
    if (moved === 0) {
      break
    }
  }
  return movedCount
}

/**
 * After a credential of an ad network is saved or removed: the synced
 * accounts of the workspaces that now read through another credential move to
 * it at once, up to an inline cap. `credentialOwnerId` is the owner whose own
 * credential changed (null: the platform one, which every workspace without
 * an own credential in effect follows). Best effort inline: what is skipped
 * or left over is continued by the hourly sweep.
 */
export async function reassignSyncCredentials(input: {
  credentialType: CredentialType
  credentialOwnerId: string | null
}): Promise<void> {
  const network = networkOfCredentialType(input.credentialType)
  if (!network) {
    return
  }
  try {
    await reconcileSyncCredentials({
      network,
      credentialOwnerId: input.credentialOwnerId,
      maxBatches: MAX_INLINE_BATCHES,
    })
  } catch (err) {
    logger.warn(
      { err, network, credentialOwnerId: input.credentialOwnerId },
      "Ads sync credential reassignment failed; the hourly sweep continues it",
    )
  }
}

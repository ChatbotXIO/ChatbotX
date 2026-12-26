import {
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "@chatbotx.io/database/repositories"
import { getSyncHealthState } from "./health"
import type { SyncHealthState } from "./schema"

export type SyncOverlay = {
  lastSyncedAt: string | null
  syncHealth: SyncHealthState
}

/**
 * What the synced copy knows about each ad account, keyed `network:accountKey`:
 * when it was last synced and how healthy the sync is. Reads our tables only
 * (no network call), so the account lists can carry it.
 */
export async function getSyncOverlays(workspaceId: string): Promise<{
  overlayByAccountKey: Map<string, SyncOverlay>
  accounts: Awaited<
    ReturnType<typeof advertisingInventoryRepository.listAccounts>
  >
}> {
  const [accounts, states] = await Promise.all([
    advertisingInventoryRepository.listAccounts({ workspaceId }),
    advertisingSyncRepository.listStates({ workspaceId }),
  ])
  const stateByAccountId = new Map(
    states.map((state) => [state.advertisingAccountId, state]),
  )
  const now = new Date()
  const overlayByAccountKey = new Map<string, SyncOverlay>()
  for (const account of accounts) {
    const state = stateByAccountId.get(account.id) ?? null
    overlayByAccountKey.set(`${account.network}:${account.accountKey}`, {
      lastSyncedAt: state?.lastSuccessAt?.toISOString() ?? null,
      syncHealth: getSyncHealthState({ state, now }),
    })
  }
  return { overlayByAccountKey, accounts }
}

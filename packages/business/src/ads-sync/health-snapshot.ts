import {
  advertisingDiscoveryRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "@chatbotx.io/database/repositories"
import { resolveCredentialIds } from "./enabled-networks"

/** How long one workspace's health rows are shared by every poll of this process (viewers poll every 5 s while a pass runs). */
const SNAPSHOT_TTL_MS = 3000
/** Snapshots kept at most per process; the oldest goes first. */
const MAX_SNAPSHOTS = 500

export type HealthSnapshot = Awaited<ReturnType<typeof readHealthSnapshot>>

/**
 * The rows `ads.getSyncHealth` derives from: at most `accountsPerNetwork`
 * accounts per network and only their sync states, the accounts with open
 * jobs, the credentials, the discovery rows. No time-dependent value is kept
 * here: health is derived from it at each read.
 */
async function readHealthSnapshot(
  workspaceId: string,
  accountsPerNetwork: number,
) {
  const [accounts, accountIdsWithOpenJobs, credentialIds, discoveries] =
    await Promise.all([
      advertisingInventoryRepository.listAccountsForHealth({
        workspaceId,
        perNetworkLimit: accountsPerNetwork,
      }),
      // A postponed pass leaves the row idle while its jobs still wait for the next one.
      advertisingSyncRepository.listAccountIdsWithOpenJobs({ workspaceId }),
      resolveCredentialIds(workspaceId),
      advertisingDiscoveryRepository.listForWorkspace({ workspaceId }),
    ])
  const accountIds = accounts.map((account) => account.id)
  const [states, insightStates] = await Promise.all([
    advertisingSyncRepository.listStates({ workspaceId, accountIds }),
    advertisingSyncRepository.listStates({
      workspaceId,
      accountIds,
      kind: "insightsDaily",
    }),
  ])
  return {
    accounts,
    states,
    insightStates,
    accountIdsWithOpenJobs,
    credentialIds,
    discoveries,
  }
}

const snapshots = new Map<
  string,
  { expiresAtMs: number; snapshot: Promise<HealthSnapshot> }
>()

const snapshotKeyOf = (workspaceId: string, accountsPerNetwork: number) =>
  `${workspaceId}:${accountsPerNetwork}`

/**
 * The workspace's health rows, shared for a few seconds by every caller of
 * this process: simultaneous polls wait for one read, a failed read is never
 * kept.
 */
export function loadHealthSnapshot(
  workspaceId: string,
  accountsPerNetwork: number,
): Promise<HealthSnapshot> {
  const key = snapshotKeyOf(workspaceId, accountsPerNetwork)
  const nowMs = Date.now()
  const cached = snapshots.get(key)
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.snapshot
  }
  snapshots.delete(key)
  if (snapshots.size >= MAX_SNAPSHOTS) {
    const oldestKey = snapshots.keys().next().value
    if (oldestKey !== undefined) {
      snapshots.delete(oldestKey)
    }
  }
  const snapshot = readHealthSnapshot(workspaceId, accountsPerNetwork)
  snapshots.set(key, { expiresAtMs: nowMs + SNAPSHOT_TTL_MS, snapshot })
  snapshot.catch(() => {
    if (snapshots.get(key)?.snapshot === snapshot) {
      snapshots.delete(key)
    }
  })
  return snapshot
}

/** A change this process just made (a sync request, a cancel, a rediscovery) shows on the next read. */
export function forgetHealthSnapshots(workspaceId: string): void {
  for (const key of snapshots.keys()) {
    if (key.startsWith(`${workspaceId}:`)) {
      snapshots.delete(key)
    }
  }
}

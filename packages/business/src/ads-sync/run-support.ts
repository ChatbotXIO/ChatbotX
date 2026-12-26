import type {
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
  AdvertisingSyncKind,
} from "@chatbotx.io/database/partials"
import {
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type RunOutcome,
  type SyncJobSettlement,
} from "@chatbotx.io/database/repositories"
import { forgetConsumerCounts } from "./credential-scope"
import { resolveSyncCredentials } from "./enabled-networks"
import { getNextSyncAfterFailure } from "./next-run"
import type { ReadFailure } from "./types"

/** A connection problem ends the account's access paths until discovery finds them again. */
const ACCESS_LOST_CATEGORIES: ReadonlySet<AdvertisingSyncErrorCategory> =
  new Set(["reconnectRequired", "notConnected"])

/** How the account's own failure is settled: a closed gate is "later" (nothing failed), the rest fail the run and its jobs. */
export function buildFailureSettlement(input: {
  failure: ReadFailure
  attempts: number
  now: Date
}): {
  outcome: RunOutcome
  jobSettlement: SyncJobSettlement
  lostAccessCategory: AdvertisingSyncErrorCategory | null
} {
  const { failure } = input
  const nextSyncAt = getNextSyncAfterFailure(input)
  if (failure.category === "throttled") {
    return {
      outcome: {
        kind: "later",
        nextSyncAt,
        waitReason: failure.waitReason ?? null,
      },
      jobSettlement: { status: "requeued" },
      lostAccessCategory: null,
    }
  }
  return {
    outcome: { kind: "failure", category: failure.category, nextSyncAt },
    jobSettlement: { status: "failed", errorCategory: failure.category },
    lostAccessCategory: ACCESS_LOST_CATEGORIES.has(failure.category)
      ? failure.category
      : null,
  }
}

/**
 * The effective credential a run of `kind` reads the account's network with.
 * An account still stored under another credential (one was saved or removed)
 * is moved to this one, and both counts are read again. With no credential the
 * sync is off for the network: the pass is retired (its token dropped, so
 * resumed work gets a fresh pass and queue job id) and null is returned.
 */
export async function resolveRunCredential(input: {
  workspaceId: string
  account: {
    id: string
    network: AdvertisingNetwork
    credentialId: string | null
  }
  kind: AdvertisingSyncKind
  queueToken: string
}): Promise<string | null> {
  const { workspaceId, account, kind, queueToken } = input
  const credentialId = (await resolveSyncCredentials(workspaceId)).get(
    account.network,
  )
  if (credentialId && account.credentialId !== credentialId) {
    await advertisingInventoryRepository.setAccountCredential({
      workspaceId,
      id: account.id,
      credentialId,
    })
    await forgetConsumerCounts(
      [account.credentialId, credentialId].flatMap((id) =>
        id ? [{ network: account.network, credentialId: id }] : [],
      ),
    )
  }
  if (!credentialId) {
    await advertisingSyncRepository.retirePass({
      workspaceId,
      advertisingAccountId: account.id,
      kind,
      queueToken,
      now: new Date(),
    })
    return null
  }
  return credentialId
}

import { db } from "@chatbotx.io/database/client"
import type {
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
} from "@chatbotx.io/database/partials"
import {
  adsAttentionGateRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type InventoryPassInput,
  type InventoryPassResult,
  type RunOutcome,
  type SyncJobSettlement,
} from "@chatbotx.io/database/repositories"
import { withLocalStatementTimeout } from "@chatbotx.io/database/statement-timeout"
import { recordInventoryPassAttention } from "../ads-attention/inventory-pass"
import { drainPendingChanges } from "../ads-attention/writer"
import { logger } from "../logger"
import { ADS_INVENTORY_ADAPTERS } from "./adapters"
import { forgetConsumerCounts } from "./credential-scope"
import { resolveSyncCredentials } from "./enabled-networks"
import { getNextSyncAfterFailure, getNextSyncAfterSuccess } from "./next-run"
import { getCurrentCadence } from "./planning"
import { type ReadFailure, RunSupersededError } from "./types"

/** A connection problem ends the account's access paths until discovery finds them again. */
const ACCESS_LOST_CATEGORIES: ReadonlySet<AdvertisingSyncErrorCategory> =
  new Set(["reconnectRequired", "notConnected"])

/** How the account's own failure is settled: a closed gate is "later" (nothing failed), the rest fail the run and its jobs. */
function buildFailureSettlement(input: {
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
 * The cadence a pass that read the account sets: replanned against the CURRENT
 * share of the budget. Planning runs after the read is written, and a failure
 * of it never discards that paid work: the account keeps its stored cadence
 * (logged), and the next pass replans again.
 */
async function replanCadenceOrKeepStored(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  advertisingAccountId: string
  storedCadenceMinutes: number | null
}): Promise<number | null> {
  const { storedCadenceMinutes, ...account } = input
  try {
    return await getCurrentCadence(account)
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: input.workspaceId,
        advertisingAccountId: input.advertisingAccountId,
      },
      "Ads sync cadence could not be replanned; the stored cadence is kept",
    )
    return storedCadenceMinutes
  }
}

/** Waiting attention changes the run applies itself after its pass; the rest is the health scanner's. */
const ATTENTION_DRAIN_BUDGET_MS = 30_000

/**
 * Writes the pass and, in the SAME transaction under the account's gate
 * (fenced by the claim like the write), records what it means for the
 * account's attention items: object changes waiting to be applied in bounded
 * transactions, and the inventory's billing contribution.
 */
async function applyPassWithAttention(
  pass: InventoryPassInput,
): Promise<InventoryPassResult> {
  return await db.transaction(async (tx) => {
    await adsAttentionGateRepository.lockAccountGateById(
      pass.advertisingAccountId,
      tx,
    )
    const applyResult = await advertisingSyncRepository.applyInventoryPass(
      pass,
      tx,
    )
    if (applyResult.applied) {
      // The attention part of the pass is bounded on its own: its statements are index probes and lookups by key.
      await withLocalStatementTimeout(tx, "10s", () =>
        recordInventoryPassAttention(tx, {
          accountKey: applyResult.accountKey,
          advertisingAccountId: pass.advertisingAccountId,
          isComplete: pass.isComplete,
          rowsByLevel: {
            campaign: pass.campaigns,
            adSet: pass.adSets,
            ad: pass.ads,
          },
          storedKeys: applyResult.storedKeys,
          unstoredKeys: applyResult.unstoredKeys,
          tombstonedKeys: applyResult.tombstonedKeys,
          now: pass.now,
        }),
      )
    }
    return applyResult
  })
}

/** Applies the pass's waiting attention changes for a bounded time; a failure only logs (the health scanner applies the rest). */
async function drainAttentionChanges(
  applyResult: Extract<InventoryPassResult, { applied: true }>,
  advertisingAccountId: string,
): Promise<void> {
  try {
    await drainPendingChanges(
      applyResult.accountKey,
      Date.now() + ATTENTION_DRAIN_BUDGET_MS,
    )
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: applyResult.accountKey.workspaceId,
        advertisingAccountId,
      },
      "Ads attention changes were not applied; the health scanner applies them",
    )
  }
}

/**
 * One inventory pass of one ad account, for the queued pass `queueToken`
 * names. Fenced end to end: only the job holding the queued token can take the
 * run, the heartbeat renews before every physical request and stops the read
 * when the run was taken over, the write and the settlement (lost access
 * paths, the async jobs) happen only while the claim is still ours. Returns
 * false when nothing ran.
 */
export async function runInventory(input: {
  workspaceId: string
  advertisingAccountId: string
  queueToken: string
}): Promise<boolean> {
  const { workspaceId, advertisingAccountId, queueToken } = input
  const account = await advertisingInventoryRepository.findAccount({
    workspaceId,
    id: advertisingAccountId,
  })
  if (!account) {
    return false
  }
  const credentialId = (await resolveSyncCredentials(workspaceId)).get(
    account.network,
  )
  if (credentialId && account.credentialId !== credentialId) {
    // The workspace reads through another credential now (one was saved or removed): the
    // account counts against that one from here on, and both counts are read again.
    await advertisingInventoryRepository.setAccountCredential({
      workspaceId,
      id: advertisingAccountId,
      credentialId,
    })
    await forgetConsumerCounts(
      [account.credentialId, credentialId].flatMap((id) =>
        id ? [{ network: account.network, credentialId: id }] : [],
      ),
    )
  }
  if (!credentialId) {
    // Nobody will run what was asked while the sync is off for this network: the pass is retired
    // (its token dropped, so resumed work gets a fresh pass and queue job id) and its jobs cancelled.
    await advertisingSyncRepository.retirePass({
      workspaceId,
      advertisingAccountId,
      queueToken,
      now: new Date(),
    })
    return false
  }
  const claimToken = crypto.randomUUID()
  const startedAt = new Date()
  const claimedRun = await advertisingSyncRepository.claimRun({
    advertisingAccountId,
    queueToken,
    claimToken,
    now: startedAt,
  })
  if (!claimedRun) {
    return false
  }
  const claimedPass = {
    workspaceId,
    advertisingAccountId,
    claimToken,
    generation: claimedRun.generation,
  }
  // Fenced: a worker that lost the run in the meantime never touches its successor's jobs.
  if (
    !(await advertisingSyncRepository.startJobs({
      ...claimedPass,
      now: startedAt,
    }))
  ) {
    return true
  }
  const settleClaimedRun = (
    now: Date,
    outcome: RunOutcome,
    jobSettlement: SyncJobSettlement,
    lostAccessCategory: AdvertisingSyncErrorCategory | null = null,
  ) =>
    advertisingSyncRepository.settleRun({
      ...claimedPass,
      now,
      outcome,
      jobSettlement,
      lostAccessCategory,
    })
  if (account.tombstonedAt || account.lifecycle !== "active") {
    await settleClaimedRun(
      startedAt,
      {
        kind: "failure",
        category: "permission",
        nextSyncAt: getNextSyncAfterFailure({
          failure: { category: "permission" },
          attempts: claimedRun.attempts,
          now: startedAt,
        }),
      },
      { status: "failed", errorCategory: "permission" },
    )
    return true
  }
  const heartbeat = async () => {
    if (
      !(await advertisingSyncRepository.heartbeat({
        ...claimedPass,
        now: new Date(),
      }))
    ) {
      throw new RunSupersededError()
    }
  }
  try {
    const accessPaths = await advertisingInventoryRepository.listAccessPaths({
      workspaceId,
      accountIds: [advertisingAccountId],
    })
    const inventoryRead = await ADS_INVENTORY_ADAPTERS[
      account.network
    ].readInventory({
      access: accessPaths
        .filter((path) => path.status === "active")
        .map((path) => ({
          authorizationKind: path.authorizationKind,
          authorizationId: path.authorizationId,
          loginCustomerId: path.loginCustomerId,
        })),
      workspaceId,
      credentialId,
      accountKey: account.accountKey,
      currency: account.currency,
      jobClass: "inventory",
      heartbeat,
    })
    const now = new Date()
    if (inventoryRead.outcome === "superseded") {
      return true
    }
    if (inventoryRead.outcome === "failed") {
      const failureSettlement = buildFailureSettlement({
        failure: inventoryRead.failure,
        attempts: claimedRun.attempts,
        now,
      })
      await settleClaimedRun(
        now,
        failureSettlement.outcome,
        failureSettlement.jobSettlement,
        failureSettlement.lostAccessCategory,
      )
      return true
    }
    const applyResult = await applyPassWithAttention({
      ...claimedPass,
      now,
      isComplete: inventoryRead.outcome === "complete",
      campaigns: inventoryRead.campaigns,
      adSets: inventoryRead.adSets,
      ads: inventoryRead.ads,
    })
    if (!applyResult.applied) {
      // The claim was taken over: the successor owns the row and its jobs.
      return true
    }
    const objectCount =
      inventoryRead.campaigns.length +
      inventoryRead.adSets.length +
      inventoryRead.ads.length
    const cadenceMinutes = await replanCadenceOrKeepStored({
      workspaceId,
      network: account.network,
      credentialId,
      advertisingAccountId,
      storedCadenceMinutes: claimedRun.cadenceMinutes,
    })
    const nextSyncAt = getNextSyncAfterSuccess({
      cadenceMinutes,
      accountId: advertisingAccountId,
      now,
    })
    if (inventoryRead.outcome === "partial") {
      // Kept, but the listing was cut: not "synced", and the jobs say so.
      await settleClaimedRun(
        now,
        { kind: "partial", objectCount, nextSyncAt, cadenceMinutes },
        { status: "failed", errorCategory: "tooLarge", objectCount },
      )
    } else {
      await settleClaimedRun(
        now,
        { kind: "success", objectCount, nextSyncAt, cadenceMinutes },
        { status: "succeeded", objectCount },
      )
    }
    await drainAttentionChanges(applyResult, advertisingAccountId)
    return true
  } catch (err) {
    if (err instanceof RunSupersededError) {
      return true
    }
    logger.error(
      { err, workspaceId, advertisingAccountId },
      "Ads inventory pass crashed",
    )
    const now = new Date()
    const failureSettlement = buildFailureSettlement({
      failure: { category: "unknown" },
      attempts: claimedRun.attempts,
      now,
    })
    await settleClaimedRun(
      now,
      failureSettlement.outcome,
      failureSettlement.jobSettlement,
    )
    return true
  }
}

import { db } from "@chatbotx.io/database/client"
import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  type AdvertisingNetwork,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
  adsAttentionRepository,
} from "@chatbotx.io/database/repositories"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
  setLocalTransactionTimeout,
} from "@chatbotx.io/database/statement-timeout"
import { isNetworkSyncEnabledForWorkspace } from "../ads-sync/enabled-networks"
import { logger } from "../logger"
import { readAuthorizationStates } from "./authorization-state"
import { isAdsAttentionEnabled } from "./keys"
import { judgeSyncHealth } from "./sync-health"
import { drainPendingChanges, writeSubjectVerdicts } from "./writer"

const MINUTE_MS = 60_000
/** Due accounts read per round of the scan. */
const DUE_BATCH_SIZE = 100
/** One run stops starting work after this (the cron runs every 2 minutes, its lock lasts 2). */
export const HEALTH_SCAN_BUDGET_MS = 90_000
/** Waiting changes one account may apply per scan; the rest stays due. */
const CHANGE_DRAIN_BUDGET_MS = 10_000
/** A busy gate or a failed check is looked at again after this. */
const RETRY_AFTER_MS = MINUTE_MS

/** What one health check did; `deferred` = gate busy, done next time; `skipped` = its workspace is being purged. */
type HealthCheckOutcome = "checked" | "notDue" | "deferred" | "skipped"

export type HealthScanCounts = {
  checked: number
  deferred: number
  skipped: number
  failed: number
}

const buildNetworkKey = (workspaceId: string, network: AdvertisingNetwork) =>
  `${workspaceId}:${network}`

/**
 * One account's sync health, in one short transaction: its gate (without
 * waiting: a busy account is deferred), the due time rechecked under it (a
 * concurrent scanner already did it), the account read by its natural key
 * (works with no sync-state row and after the row was deleted), the
 * `syncFailing` and `reconnect` verdicts written, the next deadline stored.
 */
export async function checkAccountHealth(input: {
  key: AdsAttentionAccountKey
  now: Date
  isSyncEnabled: boolean
}): Promise<HealthCheckOutcome> {
  const { key, now, isSyncEnabled } = input
  const retryAt = new Date(now.getTime() + RETRY_AFTER_MS)
  return await db.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, "5s")
    await setLocalLockTimeout(tx, "2s")
    await setLocalTransactionTimeout(tx, "10s")
    const gateAttempt = await adsAttentionGateRepository.tryLockAccountGate(
      key,
      tx,
    )
    if (gateAttempt === "busy") {
      return "deferred"
    }
    if (gateAttempt === "purging") {
      // The purge removes this account's attention state; nothing is written meanwhile.
      return "skipped"
    }
    const dueAt = await adsAttentionRepository.lockHealthCheckDueAt(key, tx)
    if (!dueAt || dueAt.getTime() > now.getTime()) {
      return "notDue"
    }
    // Read under the same gate as the due time is replaced: a writer that committed changes after
    // the scan's drain keeps its wakeup.
    const hasPendingChanges = await adsAttentionRepository.hasPendingChanges(
      key,
      tx,
    )
    const account = await adsAttentionRepository.findAccountSyncHealth(key, tx)
    if (!account) {
      // The inventory has no such account (its deletion drained the items under this gate).
      await adsAttentionRepository.setHealthCheckDueAt(
        key,
        hasPendingChanges ? retryAt : null,
        tx,
      )
      return "checked"
    }
    const [openSyncFailing] = (
      await adsAttentionRepository.listOpenItems(
        key,
        [ADS_ATTENTION_ACCOUNT_SUBJECT],
        tx,
      )
    ).filter((item) => item.kind === "syncFailing")
    // Read under the gate (a database read, no network call): the stored state of the
    // connections behind the account's active paths.
    const authorizationStates = await readAuthorizationStates(
      key.workspaceId,
      account.activeAuthorizations,
      now,
    )
    const health = judgeSyncHealth({
      account,
      isSyncEnabled,
      syncFailingRevision: openSyncFailing?.revision ?? null,
      authorizationStates,
      now,
    })
    await writeSubjectVerdicts(
      tx,
      key,
      [
        {
          subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
          kind: "syncFailing",
          verdict: health.syncFailing,
        },
        {
          subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
          kind: "reconnect",
          verdict: health.reconnect,
        },
      ],
      { observedAt: now, source: "healthScanner" },
    )
    const nextCheckAt =
      hasPendingChanges &&
      (health.nextCheckAt === null || health.nextCheckAt > retryAt)
        ? retryAt
        : health.nextCheckAt
    await adsAttentionRepository.setHealthCheckDueAt(key, nextCheckAt, tx)
    return "checked"
  })
}

/** Moves a due check later without ever waiting (a locked row is skipped), under statement and lock timeouts. */
async function deferHealthCheck(
  key: AdsAttentionAccountKey,
  now: Date,
  dueAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, "5s")
    await setLocalLockTimeout(tx, "2s")
    // Above the statement timeout: a slow statement is cancelled, the session is not terminated.
    await setLocalTransactionTimeout(tx, "8s")
    await adsAttentionRepository.deferHealthCheck({ ...key, now, dueAt }, tx)
  })
}

/**
 * The health scanner (design B): only sync health, driven by durable due
 * work. Every sync, access and lifecycle change marks its account due in its
 * own transaction; the scanner takes due accounts oldest first, checks each
 * under its gate, applies waiting inventory changes of a pass whose run died,
 * and stores the next deadline. No cursor: the due index is the queue, so two
 * scanners never undo each other (the gate and the due recheck serialize
 * them). Bounded by the batch size and the run budget.
 */
export async function scanAdsAttentionHealth(
  now: Date = new Date(),
): Promise<HealthScanCounts> {
  const counts: HealthScanCounts = {
    checked: 0,
    deferred: 0,
    skipped: 0,
    failed: 0,
  }
  if (!isAdsAttentionEnabled()) {
    return counts
  }
  const deadline = Date.now() + HEALTH_SCAN_BUDGET_MS
  const isSyncEnabledByNetworkKey = new Map<string, boolean>()
  while (Date.now() < deadline) {
    const dueAccounts = await adsAttentionRepository.listDueHealthChecks({
      now,
      limit: DUE_BATCH_SIZE,
    })
    for (const key of dueAccounts) {
      if (Date.now() >= deadline) {
        break
      }
      const retryAt = new Date(now.getTime() + RETRY_AFTER_MS)
      try {
        const networkKey = buildNetworkKey(key.workspaceId, key.network)
        let isSyncEnabled = isSyncEnabledByNetworkKey.get(networkKey)
        if (isSyncEnabled === undefined) {
          isSyncEnabled = await isNetworkSyncEnabledForWorkspace(
            key.workspaceId,
            key.network,
          )
          isSyncEnabledByNetworkKey.set(networkKey, isSyncEnabled)
        }
        await drainPendingChanges(key, Date.now() + CHANGE_DRAIN_BUDGET_MS)
        const outcome = await checkAccountHealth({ key, now, isSyncEnabled })
        if (outcome === "deferred") {
          counts.deferred += 1
          await deferHealthCheck(key, now, retryAt)
        } else if (outcome === "skipped") {
          counts.skipped += 1
        } else {
          counts.checked += 1
        }
      } catch (err) {
        counts.failed += 1
        logger.warn(
          {
            err,
            workspaceId: key.workspaceId,
            network: key.network,
            adAccountKey: key.adAccountKey,
          },
          "Ads attention health check failed; retried later",
        )
        await deferHealthCheck(key, now, retryAt)
      }
    }
    if (dueAccounts.length < DUE_BATCH_SIZE) {
      break
    }
  }
  logger.info(counts, "Ads attention health scan finished")
  return counts
}

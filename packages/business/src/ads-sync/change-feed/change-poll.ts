import type { AdvertisingSyncErrorCategory } from "@chatbotx.io/database/partials"
import {
  advertisingChangeFeedRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type ChangePollOutcome,
  type InventoryGate,
} from "@chatbotx.io/database/repositories"
import { logger } from "../../logger"
import { GOOGLE_UNREAD_INVENTORY_FIELDS } from "../adapters/google"
import { readChangedInventory } from "../adapters/google-changes"
import { getJitterMinutes } from "../cost-model"
import { resolveSyncCredentials } from "../enabled-networks"
import { isAdsChangeFeedEnabled } from "../keys"
import { type ReadFailure, RunSupersededError } from "../types"
import {
  buildChangeWindow,
  isWindowTooOld,
  toLocalChangeWindow,
} from "./change-window"
import {
  FULL_PASS_BUSY_MINUTES,
  getFailureBackoffMinutes,
  getNextPollIntervalMinutes,
  isPollSlowerThanSchedule,
  MIN_POLL_MINUTES,
  RECHECK_MINUTES,
} from "./poll-schedule"

const MINUTE_MS = 60_000
const MIN_THROTTLE_WAIT_SECONDS = 60

const CONNECTION_PROBLEM_CATEGORIES: ReadonlySet<AdvertisingSyncErrorCategory> =
  new Set(["reconnectRequired", "notConnected", "permission"])

const afterMinutes = (now: Date, minutes: number): Date =>
  new Date(now.getTime() + minutes * MINUTE_MS)

/**
 * A complete inventory pass above `afterGeneration` ended cleanly: it started
 * after the window that asked for it, so it holds everything that window named.
 * A partial or failed pass leaves the demand outstanding.
 */
export const isReconcileCovered = (input: {
  gate: InventoryGate
  afterGeneration: number
}): boolean =>
  input.gate.status === "idle" &&
  input.gate.generation > input.afterGeneration &&
  input.gate.lastSuccessAt !== null &&
  input.gate.lastAttemptAt !== null &&
  // The latest claimed pass is the one that succeeded: a later pass that was
  // claimed and then lost or retired (its success and error fields are those of an older pass) does not count.
  input.gate.lastSuccessAt.getTime() >= input.gate.lastAttemptAt.getTime() &&
  input.gate.lastErrorCategory === null

/**
 * How a failed or postponed read ends the poll. Nothing is permanent: a closed
 * gate and a busy full pass are "later" (nothing failed), a connection problem
 * is recorded and looked at again in an hour (the inventory pass owns the
 * access paths and their reconnect state), the rest backs off.
 */
function toFailureOutcome(input: {
  failure: ReadFailure
  attempts: number
  now: Date
}): ChangePollOutcome {
  const { failure, attempts, now } = input
  if (failure.category === "throttled") {
    const waitSeconds = Math.max(
      MIN_THROTTLE_WAIT_SECONDS,
      failure.retryAfterSeconds ?? 0,
    )
    return {
      kind: "later",
      nextPollAt: new Date(now.getTime() + waitSeconds * 1000),
      waitReason: failure.waitReason ?? null,
    }
  }
  const isConnectionProblem = CONNECTION_PROBLEM_CATEGORIES.has(
    failure.category,
  )
  return {
    kind: "failure",
    category: failure.category,
    nextPollAt: afterMinutes(
      now,
      isConnectionProblem
        ? RECHECK_MINUTES
        : getFailureBackoffMinutes(attempts),
    ),
  }
}

type PollContext = {
  workspaceId: string
  advertisingAccountId: string
  claimToken: string
}

/**
 * One `change_status` poll of one Google account, for the queued poll
 * `queueToken` names. The scheduled inventory pass stays the source of truth:
 * this only brings forward what Google says changed, through targeted reads
 * admitted like any other and one write that is fenced against the full pass
 * (generation, not clocks). Returns false when nothing ran.
 */
export async function runChangePoll(input: {
  workspaceId: string
  advertisingAccountId: string
  queueToken: string
}): Promise<boolean> {
  const { workspaceId, advertisingAccountId, queueToken } = input
  const claimToken = crypto.randomUUID()
  const startedAt = new Date()
  const claimedPoll = await advertisingChangeFeedRepository.claimRun({
    advertisingAccountId,
    queueToken,
    claimToken,
    now: startedAt,
  })
  if (!claimedPoll) {
    return false
  }
  const context: PollContext = { workspaceId, advertisingAccountId, claimToken }
  const settle = (now: Date, outcome: ChangePollOutcome) =>
    advertisingChangeFeedRepository.settleRun({ ...context, now, outcome })
  const heartbeat = async () => {
    if (
      !(await advertisingChangeFeedRepository.heartbeat({
        ...context,
        now: new Date(),
      }))
    ) {
      throw new RunSupersededError()
    }
  }
  try {
    const account = await advertisingInventoryRepository.findAccount({
      workspaceId,
      id: advertisingAccountId,
    })
    const credentialId = (await resolveSyncCredentials(workspaceId)).get(
      "google",
    )
    const timeZone = account?.timezone ?? null
    const completedThrough = claimedPoll.completedThrough
    const window = buildChangeWindow({ completedThrough, now: startedAt })
    const canPoll =
      isAdsChangeFeedEnabled() &&
      account?.network === "google" &&
      account.lifecycle === "active" &&
      !account.tombstonedAt &&
      credentialId !== undefined &&
      timeZone !== null &&
      toLocalChangeWindow(window, timeZone) !== null
    if (!(canPoll && account && credentialId && timeZone)) {
      await settle(startedAt, {
        kind: "idle",
        pollIntervalMinutes: MIN_POLL_MINUTES,
        nextPollAt: afterMinutes(startedAt, RECHECK_MINUTES),
      })
      return true
    }
    const gate = await advertisingChangeFeedRepository.readInventoryGate({
      advertisingAccountId,
    })
    if (!gate?.lastSuccessAt || gate.cadenceMinutes === null) {
      // No inventory to refresh yet, or the scheduled pass is waiting for budget: nothing to bring forward.
      await settle(startedAt, {
        kind: "idle",
        pollIntervalMinutes: MIN_POLL_MINUTES,
        nextPollAt: afterMinutes(startedAt, RECHECK_MINUTES),
      })
      return true
    }
    if (
      claimedPoll.reconcileAfterGeneration !== null &&
      isReconcileCovered({
        gate,
        afterGeneration: claimedPoll.reconcileAfterGeneration,
      })
    ) {
      await advertisingChangeFeedRepository.clearReconcile({
        ...context,
        now: startedAt,
      })
    }
    if (
      isPollSlowerThanSchedule({
        intervalMinutes: claimedPoll.pollIntervalMinutes,
        inventoryCadenceMinutes: gate.cadenceMinutes,
      })
    ) {
      // The scheduled pass comes sooner than another wait would: look again after it, starting fast again.
      await settle(startedAt, {
        kind: "idle",
        pollIntervalMinutes: MIN_POLL_MINUTES,
        nextPollAt: afterMinutes(startedAt, gate.cadenceMinutes),
      })
      return true
    }
    if (gate.status === "running") {
      await settle(startedAt, {
        kind: "later",
        nextPollAt: afterMinutes(startedAt, FULL_PASS_BUSY_MINUTES),
        waitReason: null,
      })
      return true
    }
    const requestReconcile = () =>
      advertisingChangeFeedRepository.requestReconcile({
        ...context,
        now: new Date(),
        afterGeneration: gate.generation,
      })
    const finish = async (foundChanges: boolean) => {
      const now = new Date()
      const pollIntervalMinutes = getNextPollIntervalMinutes({
        currentMinutes: claimedPoll.pollIntervalMinutes,
        foundChanges,
      })
      await settle(now, {
        kind: "success",
        completedThrough: window.to,
        foundChanges,
        pollIntervalMinutes,
        nextPollAt: afterMinutes(
          now,
          pollIntervalMinutes +
            getJitterMinutes(advertisingAccountId, pollIntervalMinutes),
        ),
      })
    }
    if (isWindowTooOld(window, startedAt)) {
      // Google answers for 90 days only: what is older is covered by a full pass.
      if (await requestReconcile()) {
        await finish(false)
      }
      return true
    }
    const changedInventory = await readChangedInventory({
      workspaceId,
      credentialId,
      accountKey: account.accountKey,
      currency: account.currency,
      timeZone,
      window,
      heartbeat,
    })
    if (changedInventory.outcome === "failed") {
      await settle(
        new Date(),
        toFailureOutcome({
          failure: changedInventory.failure,
          attempts: claimedPoll.attempts,
          now: new Date(),
        }),
      )
      return true
    }
    let unresolvedCount = 0
    if (changedInventory.changedCount > 0) {
      const applied = await advertisingSyncRepository.applyTargetedInventory({
        ...context,
        now: new Date(),
        expectedGeneration: gate.generation,
        observedAt: startedAt,
        unreadFields: GOOGLE_UNREAD_INVENTORY_FIELDS,
        campaigns: changedInventory.campaigns,
        adSets: changedInventory.adSets,
        ads: changedInventory.ads,
        removed: changedInventory.removed,
      })
      if (!applied.applied) {
        if (applied.reason === "fullPassActive") {
          // A full pass ran in between: this read may be older than its data. The window is read again.
          await settle(new Date(), {
            kind: "later",
            nextPollAt: afterMinutes(new Date(), FULL_PASS_BUSY_MINUTES),
            waitReason: null,
          })
        }
        return true
      }
      unresolvedCount = applied.unresolvedCount
    }
    if (
      (changedInventory.needsReconcile || unresolvedCount > 0) &&
      !(await requestReconcile())
    ) {
      return true
    }
    logger.info(
      {
        workspaceId,
        advertisingAccountId,
        changedCount: changedInventory.changedCount,
        requestCount: changedInventory.requestCount,
        needsReconcile: changedInventory.needsReconcile || unresolvedCount > 0,
      },
      "Ads change poll finished",
    )
    await finish(changedInventory.changedCount > 0)
    return true
  } catch (err) {
    if (err instanceof RunSupersededError) {
      return true
    }
    logger.error(
      { err, workspaceId, advertisingAccountId },
      "Ads change poll crashed",
    )
    const now = new Date()
    await settle(
      now,
      toFailureOutcome({
        failure: { category: "unknown" },
        attempts: claimedPoll.attempts,
        now,
      }),
    )
    return true
  }
}

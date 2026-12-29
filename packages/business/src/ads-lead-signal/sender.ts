import { db } from "@chatbotx.io/database/client"
import type { AdsLeadSignalReason } from "@chatbotx.io/database/partials"
import {
  adsLeadSignalRepository,
  ERASED_EVENT_ERROR,
  type LockedDueSignal,
} from "@chatbotx.io/database/repositories/ads-lead"
import { isAdsLeadSignalsDisabled } from "../ads-lead/env"
import { admitSignal } from "../ads-sync/admission"
import { logger } from "../logger"
import { withBlockedOwnerGuard } from "../workspace-lifecycle/with-blocked-owner-guard"
import { getSignalAdapter, type SignalHandoffDeps } from "./adapters"
import { classifySignalFailure } from "./error-table"

const MS_PER_MINUTE = 60_000
const MS_PER_SECOND = 1000
/** How often the sender looks at a handed-off signal's record in the network's own sender. */
const SETTLE_INTERVAL_MS = 10 * MS_PER_MINUTE
/** How long the signals of a frozen workspace wait before the sender looks again. */
const FROZEN_RECHECK_MS = 10 * MS_PER_MINUTE
const DESTINATION_BATCH = 20
const DESTINATION_LIMIT = 50
const SETTLE_BATCH = 100
/** One run stays under the lock of its schedule. */
const RUN_BUDGET_MS = 40_000

/** The part of a signal's attempt that must happen after its transaction committed. */
type AfterCommit = (() => Promise<void>) | undefined

/**
 * One attempt at one due signal, in one transaction that holds the lead (shared) and the signal
 * (exclusive): the checks, the admission, the hand-off to the network's own sender, and the
 * signal's new state commit together or not at all. From the moment the attempt starts the stage
 * is used up, so an undone status can no longer take the signal back.
 */
export const processSignal = async (
  id: string,
  now: Date = new Date(),
  deps: SignalHandoffDeps = {},
): Promise<void> => {
  let afterCommit: AfterCommit
  try {
    afterCommit = await db.transaction((tx) => attempt(id, now, tx, deps))
  } catch (err) {
    logger.warn({ err, signalId: id }, "lead signal attempt failed; will retry")
    await db
      .transaction((tx) =>
        adsLeadSignalRepository.backoffAfterError(
          { id, now, reason: "temporaryError" },
          tx,
        ),
      )
      .catch((backoffError) =>
        logger.error(
          { err: backoffError, signalId: id },
          "lead signal retry could not be scheduled",
        ),
      )
    return
  }
  if (afterCommit) {
    // The conversion is stored; a queue that is down is picked up by the stranded-event sweep.
    await afterCommit().catch((err) =>
      logger.warn({ err, signalId: id }, "lead signal upload was not queued"),
    )
  }
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

const attempt = async (
  id: string,
  now: Date,
  tx: Transaction,
  deps: SignalHandoffDeps,
): Promise<AfterCommit> => {
  const signal = await adsLeadSignalRepository.lockDue({ id, now }, tx)
  if (!signal) {
    return
  }
  const conclude = (
    state: "skipped" | "failed" | "expired",
    reason: AdsLeadSignalReason,
  ) => adsLeadSignalRepository.conclude({ id, state, reason }, tx)
  if (signal.leadErased || signal.leadIsTest) {
    await conclude("skipped", signal.leadErased ? "erased" : "testLead")
    return
  }
  const adapter = getSignalAdapter(signal.network)
  if (!adapter?.availability.available) {
    await adsLeadSignalRepository.postpone(
      {
        id,
        nextAttemptAt: new Date(now.getTime() + SETTLE_INTERVAL_MS),
        reason: "paused",
      },
      tx,
    )
    return
  }
  if (now.getTime() - signal.eventTime.getTime() > adapter.retryWindowMs) {
    await conclude("expired", "tooOld")
    return
  }
  const admission = await admitSignal({
    workspaceId: signal.workspaceId,
    network: signal.network,
    credentialKey: adapter.credentialKey(signal),
    now: now.getTime(),
  })
  if (!admission.admitted) {
    // Later, not failed: the budget is the network's, and nothing was used up.
    await adsLeadSignalRepository.postpone(
      {
        id,
        nextAttemptAt: new Date(
          now.getTime() + admission.retryAfterSeconds * MS_PER_SECOND,
        ),
        reason:
          admission.reason === "budget" ? "waitingForBudget" : "temporaryError",
      },
      tx,
    )
    return
  }
  const handoff = await adapter.handoff(signal, tx, deps)
  if (handoff.kind === "handedOff") {
    await adsLeadSignalRepository.conclude(
      {
        id,
        state: "handedOff",
        deliveryRef: handoff.deliveryRef,
        nextCheckAt: new Date(now.getTime() + SETTLE_INTERVAL_MS),
      },
      tx,
    )
    return handoff.afterCommit
  }
  await settleRefusal(signal, handoff.reason, now, tx)
}

/** A refusal is a skip, a failure a person fixes, or a wait, as the network's error table says. */
const settleRefusal = async (
  signal: LockedDueSignal,
  reason: AdsLeadSignalReason,
  now: Date,
  tx: Transaction,
): Promise<void> => {
  const failureClass = classifySignalFailure(signal.network, reason)
  if (failureClass === "temporary") {
    await adsLeadSignalRepository.backoffAfterError(
      { id: signal.id, now, reason },
      tx,
    )
    return
  }
  await adsLeadSignalRepository.conclude(
    {
      id: signal.id,
      state: failureClass === "skip" ? "skipped" : "failed",
      reason,
    },
    tx,
  )
}

/** The due signals of one ad account, oldest first, a batch at a time until none is due or time is up. */
export const sendDueSignalsOfDestination = async (
  destination: { workspaceId: string; network: string; adAccountId: string },
  now: Date,
  deadline: number,
  clock: () => number = Date.now,
  deps: SignalHandoffDeps = {},
): Promise<number> => {
  let processed = 0
  while (clock() < deadline) {
    const ids = await adsLeadSignalRepository.listDueIds({
      ...destination,
      now,
      limit: DESTINATION_BATCH,
    })
    if (ids.length === 0) {
      break
    }
    for (const id of ids) {
      await processSignal(id, now, deps)
      processed += 1
    }
    // A signal that stays due (busy elsewhere, or waiting on the budget) is not asked again within this run.
    if (ids.length < DESTINATION_BATCH) {
      break
    }
  }
  return processed
}

type GoogleEventStatus = string | null

/** What the network's own record says about a handed-off signal. */
const settlementOf = (
  eventStatus: GoogleEventStatus,
  eventError: string | null,
):
  | { to: "sent" | "failed" | "expired"; reason: AdsLeadSignalReason | null }
  | { to: "handedOff" } => {
  switch (eventStatus) {
    case "processed":
      return { to: "sent", reason: null }
    case "failed":
      return {
        to: "failed",
        reason: eventError === ERASED_EVENT_ERROR ? "erased" : "rejected",
      }
    case "skipped_expired":
      return { to: "expired", reason: "tooOld" }
    case "skipped_no_account":
      return { to: "failed", reason: "needsReconnect" }
    case null:
      // The record is gone (purged): there is nothing left to wait for.
      return { to: "failed", reason: "rejected" }
    default:
      // pending, sending, sent (accepted, being processed): not finished.
      return { to: "handedOff" }
  }
}

/** Moves handed-off signals to what the network's own sender made of them; the sender's own retries and polling stay its own. */
export const settleHandedOffSignals = async (now: Date): Promise<number> => {
  const due = await adsLeadSignalRepository.listHandedOffToSettle({
    now,
    limit: SETTLE_BATCH,
  })
  for (const row of due) {
    const settlement = settlementOf(row.eventStatus, row.eventError)
    await adsLeadSignalRepository.settle({
      id: row.id,
      to: settlement.to,
      reason: "reason" in settlement ? settlement.reason : null,
      sentAt: settlement.to === "sent" ? now : null,
      nextCheckAt:
        settlement.to === "handedOff"
          ? new Date(now.getTime() + SETTLE_INTERVAL_MS)
          : undefined,
    })
  }
  return due.length
}

/**
 * The sweep (every minute): settles handed-off signals, then sends the due ones, one ad account
 * at a time. A paused engine (`ADS_LEAD_SIGNALS_DISABLED`) hands nothing over; a frozen
 * workspace is skipped.
 */
export const runLeadSignalSweep = async (
  clock: () => number = Date.now,
  deps: SignalHandoffDeps = {},
): Promise<{ settled: number; processed: number }> => {
  const startedAt = clock()
  const now = new Date(startedAt)
  const settled = await settleHandedOffSignals(now)
  if (isAdsLeadSignalsDisabled()) {
    return { settled, processed: 0 }
  }
  const deadline = startedAt + RUN_BUDGET_MS
  let processed = 0
  const destinations = await adsLeadSignalRepository.listDueDestinations({
    now,
    limit: DESTINATION_LIMIT,
  })
  for (const destination of destinations) {
    if (clock() >= deadline) {
      break
    }
    const sent = await withBlockedOwnerGuard(destination.workspaceId, () =>
      sendDueSignalsOfDestination(destination, now, deadline, clock, deps),
    )
    if (sent === undefined) {
      // A frozen workspace: its signals wait, and do not take the place of the others in the next run.
      await adsLeadSignalRepository.postponeDue({
        ...destination,
        now,
        until: new Date(now.getTime() + FROZEN_RECHECK_MS),
      })
    }
    processed += sent ?? 0
  }
  return { settled, processed }
}

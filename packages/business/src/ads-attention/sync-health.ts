import type { AdsAttentionAccountSyncHealth } from "@chatbotx.io/database/repositories"
import { STALLED_AFTER_MS } from "../ads-sync/health"
import type { AuthorizationState } from "./authorization-state"
import type { AttentionVerdict } from "./classification"

const MINUTE_MS = 60_000
/** A queued pass no worker has claimed this long after it was queued (kept across redrives) is stranded work. */
export const STRANDED_QUEUE_MS = 30 * MINUTE_MS
/** An idle account this long past its scheduled time (at least, or twice its cadence) is overdue: nothing ran it. */
export const OVERDUE_GRACE_MS = 60 * MINUTE_MS

/**
 * Failure evidence that means the sync is failing (`failureReasonCode`):
 * failed passes and a stalled worker. A lost connection is `reconnect`, a
 * removed one the seller's choice, a cut listing kept data, a throttle later.
 */
const SYNC_FAILURE_REASONS: ReadonlySet<string> = new Set([
  "transient",
  "permission",
  "invalidRequest",
  "unknown",
  "stalled",
])

type SyncState = NonNullable<AdsAttentionAccountSyncHealth["syncState"]>

const overdueGraceMs = (state: SyncState): number =>
  Math.max(OVERDUE_GRACE_MS, 2 * (state.cadenceMinutes ?? 0) * MINUTE_MS)

/** Why the sync is failing now, from the stored state alone, or null when nothing says it is. */
function findSyncFailure(state: SyncState, now: Date): string | null {
  const nowMs = now.getTime()
  if (
    state.status === "running" &&
    nowMs - (state.lastHeartbeatAt?.getTime() ?? 0) > STALLED_AFTER_MS
  ) {
    return "stalled"
  }
  if (
    state.status === "queued" &&
    state.queuedSince !== null &&
    nowMs - state.queuedSince.getTime() > STRANDED_QUEUE_MS
  ) {
    return "stranded"
  }
  if (
    state.failingSince !== null &&
    state.failureReasonCode !== null &&
    SYNC_FAILURE_REASONS.has(state.failureReasonCode)
  ) {
    return state.failureReasonCode
  }
  if (
    state.status === "idle" &&
    state.nextSyncAt !== null &&
    nowMs - state.nextSyncAt.getTime() > overdueGraceMs(state)
  ) {
    return "overdue"
  }
  return null
}

/** The earliest future time the stored state can turn into a failure (a heartbeat, a queue, a schedule), or null. */
function findNextDeadline(state: SyncState, now: Date): Date | null {
  const deadlineMs = (() => {
    switch (state.status) {
      case "running":
        return (state.lastHeartbeatAt?.getTime() ?? 0) + STALLED_AFTER_MS
      case "queued":
        return state.queuedSince === null
          ? null
          : state.queuedSince.getTime() + STRANDED_QUEUE_MS
      case "idle":
        return state.nextSyncAt === null
          ? null
          : state.nextSyncAt.getTime() + overdueGraceMs(state)
      default:
        return state.status satisfies never
    }
  })()
  // One millisecond past the threshold, so the check finds it crossed.
  return deadlineMs !== null && deadlineMs >= now.getTime()
    ? new Date(deadlineMs + 1)
    : null
}

/** The earlier of two optional times. */
const earliestOf = (first: Date | null, second: Date | null): Date | null => {
  if (first === null || second === null) {
    return first ?? second
  }
  return first <= second ? first : second
}

/** Every active path's connection is stored as needing a reconnect (all of them read, at least one). */
function areAllActiveConnectionsLapsed(
  account: AdsAttentionAccountSyncHealth,
  authorizationStates: readonly AuthorizationState[],
): boolean {
  return (
    account.activeAccessCount > 0 &&
    authorizationStates.length === account.activeAccessCount &&
    authorizationStates.every((state) => state.status === "reconnectRequired")
  )
}

/** One millisecond past the earliest future expiry of a connected authorization, or null. */
function findNextConnectionExpiry(
  authorizationStates: readonly AuthorizationState[],
  now: Date,
): Date | null {
  const expiryMs = authorizationStates.flatMap((state) =>
    state.status === "connected" &&
    state.expiresAt !== null &&
    state.expiresAt.getTime() >= now.getTime()
      ? [state.expiresAt.getTime()]
      : [],
  )
  return expiryMs.length === 0 ? null : new Date(Math.min(...expiryMs) + 1)
}

/**
 * The sync's own health of one account and when to look again.
 *
 * - `reconnect`: failing when no usable access path is left and one was lost
 *   because its authorization must be reconnected (discovery records it on
 *   the path) or the last pass said so, or when every active path's
 *   connection is stored as needing a reconnect (invalid, undecodable or
 *   expired: `authorizationStates`, read before any sync notices); healthy
 *   otherwise. An unknown connection state (TikTok, a removed connection, an
 *   account with more paths than were read) never opens it. Needs no sync
 *   state. A connection that expires later is looked at again then.
 * - `syncFailing`: failing on a stalled worker, stranded queued work, failure
 *   evidence kept since a failed pass or a stall, or a missed schedule.
 *   Resolution needs genuine recovery: no evidence left AND a pass read the
 *   account after the item's last write, by revision (`lastReadRevision`,
 *   taken under the gate when the pass settled), never by clocks; a queue or a
 *   claim alone is not recovery (unknown, the item stays). Unknown without a sync state or
 *   while the network's sync is off; healthy for an account that is not
 *   active (not selected, access lost: it is not scheduled).
 */
export function judgeSyncHealth(input: {
  account: AdsAttentionAccountSyncHealth
  isSyncEnabled: boolean
  /** The open `syncFailing` item's revision, or null when none is open. */
  syncFailingRevision: number | null
  /** The stored connection state of each of `account.activeAuthorizations`, in order. */
  authorizationStates: readonly AuthorizationState[]
  now: Date
}): {
  syncFailing: AttentionVerdict
  reconnect: AttentionVerdict
  nextCheckAt: Date | null
} {
  const { account, now } = input
  const state = account.syncState
  const hasLostAccessToReconnect =
    account.activeAccessCount === 0 &&
    (account.hasReconnectRequiredAccess ||
      state?.lastErrorCategory === "reconnectRequired")
  const mustReconnect =
    hasLostAccessToReconnect ||
    areAllActiveConnectionsLapsed(account, input.authorizationStates)
  const reconnect: AttentionVerdict = mustReconnect
    ? { state: "failing", reasonCode: "reconnectRequired" }
    : { state: "healthy" }
  const connectionExpiry = findNextConnectionExpiry(
    input.authorizationStates,
    now,
  )
  if (!(state && input.isSyncEnabled)) {
    return {
      syncFailing: { state: "unknown" },
      reconnect,
      nextCheckAt: connectionExpiry,
    }
  }
  if (account.lifecycle !== "active" || account.isTombstoned) {
    return {
      syncFailing: { state: "healthy" },
      reconnect,
      nextCheckAt: connectionExpiry,
    }
  }
  const failure = findSyncFailure(state, now)
  const nextCheckAt = earliestOf(findNextDeadline(state, now), connectionExpiry)
  if (failure !== null) {
    return {
      syncFailing: { state: "failing", reasonCode: failure },
      reconnect,
      nextCheckAt,
    }
  }
  const hasRecovered =
    input.syncFailingRevision === null ||
    account.lastReadRevision > input.syncFailingRevision
  return {
    syncFailing: hasRecovered ? { state: "healthy" } : { state: "unknown" },
    reconnect,
    nextCheckAt,
  }
}

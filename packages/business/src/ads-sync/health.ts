import type { SyncHealthState } from "./schema"

const MINUTE_MS = 60_000
/**
 * A pass due (or asked for) this long ago that has not started, or a running
 * pass whose heartbeat is this old, is shown as delayed: a stopped worker
 * shows within 10 minutes. The scanner takes a stalled run over later
 * (`STALLED_AFTER_MS`, 15 minutes), so a slow page is not cut short.
 */
export const DELAYED_AFTER_MS = 10 * MINUTE_MS
/** A run that stopped heartbeating this long is taken over by the scanner (and counts as a failing sync for attention). */
export const STALLED_AFTER_MS = 15 * MINUTE_MS

type SyncHealthInput = {
  state: {
    status: "idle" | "queued" | "running"
    cadenceMinutes: number | null
    nextSyncAt: Date | null
    lastRequestedAt: Date | null
    lastAttemptAt: Date | null
    lastSuccessAt: Date | null
    lastErrorCategory: string | null
    lastHeartbeatAt: Date | null
  } | null
  now: Date
}

type SyncState = NonNullable<SyncHealthInput["state"]>

/** The pass is due (its time came, or a person asked after the last attempt) and has not started for `DELAYED_AFTER_MS`. */
function isStartOverdue(state: SyncState, nowMs: number): boolean {
  const delayedBeforeMs = nowMs - DELAYED_AFTER_MS
  const isScheduledPassOverdue =
    state.nextSyncAt !== null && state.nextSyncAt.getTime() < delayedBeforeMs
  const lastRequestedAtMs = state.lastRequestedAt?.getTime() ?? 0
  const isRequestedPassOverdue =
    state.status === "queued" &&
    lastRequestedAtMs > (state.lastAttemptAt?.getTime() ?? 0) &&
    lastRequestedAtMs < delayedBeforeMs
  return isScheduledPassOverdue || isRequestedPassOverdue
}

export function getSyncHealthState(input: SyncHealthInput): SyncHealthState {
  const { state, now } = input
  if (!state) {
    return "notSynced"
  }
  const nowMs = now.getTime()
  if (state.status === "running") {
    const lastHeartbeatMs = state.lastHeartbeatAt?.getTime() ?? 0
    return nowMs - lastHeartbeatMs > DELAYED_AFTER_MS ? "delayed" : "syncing"
  }
  // A pass that should have started 10 minutes ago is delayed whatever the previous one ended
  // with (that stays in `lastErrorCategory`): a stopped worker must never read as an old failure.
  if (state.cadenceMinutes !== null && isStartOverdue(state, nowMs)) {
    return "delayed"
  }
  if (state.lastErrorCategory === "tooLarge") {
    return "incomplete"
  }
  if (state.lastErrorCategory && state.lastErrorCategory !== "throttled") {
    return "failing"
  }
  if (state.cadenceMinutes === null) {
    return "waiting"
  }
  if (!state.lastSuccessAt) {
    return "notSynced"
  }
  const overdueMs = 2 * state.cadenceMinutes * MINUTE_MS
  return nowMs - state.lastSuccessAt.getTime() > overdueMs ? "delayed" : "ok"
}

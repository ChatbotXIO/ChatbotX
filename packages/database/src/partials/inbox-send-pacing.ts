import type { ChannelType } from "./channel"

/**
 * How fast one integration (inbox) may be handed outbound broadcast sends.
 * A channel without a policy has no cap: its sends are only spread evenly.
 * `initialCapPerSecond` is the start (and the ceiling) of the adaptive cap, in
 * messages per second.
 */
export type InboxSendPacingPolicy = {
  channel: ChannelType
  initialCapPerSecond: number
}

export const inboxSendPacingPolicies: readonly InboxSendPacingPolicy[] = [
  { channel: "messenger", initialCapPerSecond: 40 },
  { channel: "instagram", initialCapPerSecond: 40 },
  { channel: "whatsapp", initialCapPerSecond: 80 },
]

export const findInboxSendPacingPolicy = (
  channel: ChannelType,
): InboxSendPacingPolicy | undefined =>
  inboxSendPacingPolicies.find((policy) => policy.channel === channel)

/**
 * How many times a broadcast tick hands the share an inbox could not use
 * (drained, or out of in-flight room) to the inboxes that can.
 */
export const INBOX_SEND_FILL_ROUNDS = 4

/** Sends are booked at most this far ahead of the booking time. */
export const INBOX_SEND_HORIZON_MS = 70_000

/**
 * Send-time admission (GCRA at the current cap): a job may start at once when
 * it is at most this many messages ahead of the cap's even pace. A job heavier
 * than this is allowed its own weight.
 */
export const INBOX_SEND_ADMISSION_BURST = 5

/** A wake this early (ms) before the held slot still counts as "woke early". */
export const INBOX_SEND_ADMISSION_EARLY_TOLERANCE_MS = 50

/**
 * Admission and reservation calendars outlive their tail (the latest time they
 * promise) by this long: each write sets the key's TTL to the distance to the
 * tail plus this, so the TTL is right however far the tail runs.
 */
export const INBOX_SEND_ADMISSION_TTL_MS = INBOX_SEND_HORIZON_MS * 3 + 60_000

/**
 * A claim on the in-flight ledger is due for a check this long after the job's
 * planned start (and after each renewal): the planner then keeps the place
 * while the job is still queued and frees it when the job finished or is gone.
 */
export const INBOX_SEND_CLAIM_GRACE_MS = 900_000

/**
 * The most inboxes one broadcast works per planner tick. A larger broadcast
 * rotates through its inboxes by the minute, so one tick costs a bounded number
 * of database and Redis calls however many inboxes the workspace has.
 */
export const INBOX_SEND_MAX_LANES_PER_TICK = 16

/**
 * Of a tick's lanes, at least this many (while there are such inboxes) go to
 * inboxes not known to hold recipients (found by rotation), more when the
 * holders leave lanes unused, so no inbox starves behind holders that cannot
 * send.
 */
export const INBOX_SEND_ROTATION_LANES = 4

/**
 * Statement timeout of a scoped read of an inbox not known to hold recipients:
 * proving it empty can scan much of the pending audience. On timeout the inbox
 * is neither sent nor drained this tick and gets another turn by rotation.
 */
export const INBOX_SEND_PROBE_TIMEOUT_MS = 250

/**
 * Statement timeout of a scoped read of a lane that is not a probe (a known
 * holder, or any lane of a broadcast whose inboxes fit in one tick, where no
 * head read tells holders from the rest): more generous, so a cold-cache read
 * of a real holder does not starve, but still bounded.
 */
export const INBOX_SEND_LANE_READ_TIMEOUT_MS = 2000

/** The most past-due claims one inbox reconciles per planner tick. */
export const INBOX_SEND_RECONCILE_LIMIT = 200

/** The most past-due claims one planner tick reconciles across all of a broadcast's inboxes. */
export const INBOX_SEND_RECONCILE_TICK_BUDGET = 500

/**
 * An inbox's in-flight ledger is forgotten only after this long with no claim,
 * renewal or release on it (counted from its furthest deadline): its members
 * must survive a send outage and the gaps between broadcasts.
 */
export const INBOX_SEND_LEDGER_IDLE_TTL_MS = 86_400_000

/**
 * Messages one in-flight job is assumed to cost when the in-flight window is
 * sized from the cap. The window only bounds the backlog; the send-time gate
 * enforces the rate with real weights.
 */
export const INBOX_SEND_CLAIM_MEAN_WEIGHT = 1.5

/** A source that does not book again within this time stops counting as demand. */
export const INBOX_SEND_DEMAND_TTL_MS = 150_000

/**
 * Most recipients or claims one pacing script call handles. A larger tick is
 * split into sequential calls, so no call holds the single-threaded cache Redis
 * for more than about a millisecond.
 */
export const INBOX_SEND_SCRIPT_CHUNK = 100

/** Most sources (broadcasts) that may hold demand on one inbox at a time. */
export const INBOX_SEND_MAX_SOURCES = 500

/** The cap never drops below this many messages per second. */
export const INBOX_SEND_MIN_CAP_PER_SECOND = 1

/** The cap is cut at most once per this time; heavier signals only extend the pause. */
export const INBOX_SEND_CUT_COOLDOWN_MS = 30_000

/** Cap state outlives its last write by this long (and never ends before a pause does). */
export const INBOX_SEND_STATE_TTL_MS = 3_600_000

/**
 * Recovery after the last bad signal: nothing for `INBOX_SEND_RECOVERY_QUIET_MS`,
 * then, per `intervalMs`, raise the cap by `stepPerSecond`.
 */
export type InboxSendRecoveryRule = {
  intervalMs: number
  stepPerSecond: number
}

export const INBOX_SEND_RECOVERY_QUIET_MS = 120_000

/**
 * Fresh usage headers in the quiet window prove the budget is healthy, so they
 * earn the faster rule.
 */
export const inboxSendRecovery: {
  fresh: InboxSendRecoveryRule
  stale: InboxSendRecoveryRule
} = {
  fresh: { intervalMs: 60_000, stepPerSecond: 2 },
  stale: { intervalMs: 300_000, stepPerSecond: 1 },
}

/** A good reading is recorded at most this often per inbox per process. */
export const INBOX_SEND_GOOD_FEEDBACK_INTERVAL_MS = 60_000

/**
 * What one send told us about the integration's budget, whatever the channel.
 * `usagePercent` / `regainAfterMs` are `null` when the response carried no
 * reading (which is not the same as a reading of zero).
 */
export type InboxSendSignal = {
  rateLimited: boolean
  usagePercent: number | null
  regainAfterMs: number | null
}

/** One row of the cut table: what a bad reading does to the cap and the pause. */
export type InboxSendCutRule = {
  /** The cap is multiplied by this (floored, never below the minimum). */
  capFactor: number
  /** Pause when the signal carries no regain estimate of its own. */
  fallbackPauseMs: number
  matches: (reading: InboxSendSignal) => boolean
}

const hasRegainEstimate = (reading: InboxSendSignal): boolean =>
  reading.regainAfterMs !== null && reading.regainAfterMs > 0

const usageAtLeast = (reading: InboxSendSignal, percent: number): boolean =>
  reading.usagePercent !== null && reading.usagePercent >= percent

export const inboxSendCutRules: readonly InboxSendCutRule[] = [
  {
    capFactor: 0.5,
    fallbackPauseMs: 0,
    matches: hasRegainEstimate,
  },
  {
    capFactor: 0.5,
    fallbackPauseMs: 60_000,
    matches: (reading) => reading.rateLimited,
  },
  {
    capFactor: 0.5,
    fallbackPauseMs: 30_000,
    matches: (reading) => usageAtLeast(reading, 90),
  },
  {
    capFactor: 0.8,
    fallbackPauseMs: 0,
    matches: (reading) => usageAtLeast(reading, 75),
  },
]

import {
  BROADCAST_DISPATCH_WINDOW_MS,
  type InboxSendSignal,
  inboxSendCutRules,
} from "@chatbotx.io/database/partials"

export type { InboxSendSignal } from "@chatbotx.io/database/partials"

/**
 * What the feedback script applies for one signal. A signal that matched no
 * cut rule is good: it never touches the cap, it only proves headers are
 * still arriving (`hasHeader`).
 */
export type InboxSendFeedbackAction = {
  isBad: boolean
  hasHeader: boolean
  /** The cap is multiplied by this; 1 for a good signal. */
  capFactor: number
  /** The pause is extended to at least this long from now; 0 for none. */
  pauseMs: number
}

const finiteOrNull = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null

const sanitizeSignal = (signal: InboxSendSignal): InboxSendSignal => ({
  rateLimited: signal.rateLimited,
  usagePercent: finiteOrNull(signal.usagePercent),
  regainAfterMs: finiteOrNull(signal.regainAfterMs),
})

/**
 * Turns one send's signal into the action for the state machine, or `null`
 * when there is nothing to record (a good signal with no usage header says
 * nothing about the budget, so it must not count as "usage 0").
 *
 * Several rows can match one signal: the heaviest cut wins, and the pause is
 * the longest one. A regain estimate the response names beats the row's own
 * fallback pause.
 */
export const resolveFeedbackAction = (
  rawSignal: InboxSendSignal,
): InboxSendFeedbackAction | null => {
  const signal = sanitizeSignal(rawSignal)
  const regainMs =
    signal.regainAfterMs !== null && signal.regainAfterMs > 0
      ? signal.regainAfterMs
      : 0
  const matched = inboxSendCutRules.filter((rule) => rule.matches(signal))
  const hasHeader = signal.usagePercent !== null
  if (matched.length === 0) {
    return hasHeader
      ? { isBad: false, hasHeader, capFactor: 1, pauseMs: 0 }
      : null
  }
  return {
    isBad: true,
    hasHeader,
    capFactor: Math.min(...matched.map((rule) => rule.capFactor)),
    pauseMs: Math.max(
      ...matched.map((rule) =>
        regainMs > 0 ? regainMs : rule.fallbackPauseMs,
      ),
    ),
  }
}

/**
 * Milliseconds between two recipients of one booking: the window shared by
 * the recipients the rate asks for, so the pace matches the broadcast's
 * `ratePerMinute` even when fewer recipients are left to send.
 */
export const spreadSpacingMs = (
  recipientCount: number,
  ratePerMinute: number,
): number =>
  BROADCAST_DISPATCH_WINDOW_MS / Math.max(recipientCount, ratePerMinute, 1)

/** Why the send-time gate did not admit a job. */
const deferredReasons = [
  "early",
  "reserved",
  "busy",
  "paused",
  "horizonFull",
] as const

export type DeferredSendReason = (typeof deferredReasons)[number]

export type AdmittedSend = { outcome: "admitted" }

/**
 * The gate said wait. `retryInMs` is a duration measured by Redis TIME (add it
 * to the worker's clock to get the BullMQ delay). `heldSlotAt` is the wakeup
 * slot, as an absolute Redis time that is only ever handed back to the gate,
 * or `null` when no slot is kept (paused, horizon full).
 */
export type DeferredSend = {
  outcome: "deferred"
  reason: DeferredSendReason
  retryInMs: number
  heldSlotAt: number | null
}

export type AdmitSendResult = AdmittedSend | DeferredSend

/** Reads the gate script's `{ reason, retryInMs, slotAt }` reply. */
export const parseAdmitSendReply = (
  reply: readonly [string, number, number],
): AdmitSendResult => {
  const [reason, retryInMs, slotAt] = reply
  if (reason === "admitted") {
    return { outcome: "admitted" }
  }
  const deferredReason = deferredReasons.find((known) => known === reason)
  if (!deferredReason) {
    throw new Error(`Unknown inbox send gate reply: ${reason}`)
  }
  return {
    outcome: "deferred",
    reason: deferredReason,
    retryInMs: Math.max(1, retryInMs),
    heldSlotAt: slotAt > 0 ? slotAt : null,
  }
}

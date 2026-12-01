import type { VoiceCallSession } from "@chatbotx.io/redis"
import type { VoiceInboundPayload } from "../schema"

/**
 * Call rules shared by every voice provider's state machine (Twilio webhook,
 * AudioCodes Bot API). Pure: no Redis, no I/O.
 */

/** No outgoing message for this long with nothing pending → hang up. */
export const IDLE_HANGUP_MS = 10_000
/** Re-prompts of a pending question on silence before the call hangs up. */
export const MAX_REPROMPTS = 2
/** A pending quick-reply menu keeps the call listening at most this long. */
export const PENDING_HANGUP_MS = 60_000

/**
 * Spoken when a call reaches no usable inbox. The worker's call-start handler
 * keeps its own copy of the same line.
 */
export const VOICE_CALL_FALLBACK_TEXT =
  "Sorry, this number is not available right now."

/** A quick-reply menu is pending on the call. */
export const hasMenu = (session: Pick<VoiceCallSession, "digitMap">) =>
  Object.keys(session.digitMap).length > 0

/** A complete answer (not a quick-reply choice) to a Get User Data question. */
export const isAnswer = (payload: VoiceInboundPayload): boolean =>
  payload.kind === "speech" ||
  (payload.kind === "digits" && payload.quickReplyPostback === null)

export type KeypadDecision =
  | { kind: "quickReply"; postback: string }
  | { kind: "submit" }
  | { kind: "buffer" }

/**
 * Keys while a Get User Data question is pending (or about to be asked). A
 * lone digit mapped to a quick reply, with nothing buffered and not ended by
 * `#`, picks that reply; keys ended by `#` submit the buffer plus these keys;
 * anything else is added to the key buffer (a partial answer is never
 * submitted on its own).
 */
export function keypadDecision(p: {
  session: Pick<VoiceCallSession, "digitMap" | "keyBuffer">
  digits: string
  finishedOnHash: boolean
}): KeypadDecision {
  const postback =
    !p.finishedOnHash && p.session.keyBuffer === "" && p.digits.length === 1
      ? p.session.digitMap[p.digits]
      : undefined
  if (postback) {
    return { kind: "quickReply", postback }
  }
  return p.finishedOnHash ? { kind: "submit" } : { kind: "buffer" }
}

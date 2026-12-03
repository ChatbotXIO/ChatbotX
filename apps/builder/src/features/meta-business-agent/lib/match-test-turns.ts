// A turn belongs to a reply when it started at most this long before Meta's own
// reply time (both clocks are Meta's, so no skew allowance is needed).
export const TURN_BEFORE_REPLY_MS = 60_000
// Only when Meta sent no reply time: the turn time (Meta) is compared with this
// browser's send/receive times, give or take this much clock skew.
export const TURN_MATCH_MARGIN_MS = 10_000

export type ReplyTiming = {
  replyId: number
  /** Client time (ms) when the message that got this reply was sent. */
  sentAtMs: number
  /** Client time (ms) when the reply arrived. */
  receivedAtMs: number
  /** Meta's time (ms) for the reply; null when Meta sent none (the browser window is used instead). */
  repliedAtMs: number | null
}

export type TurnTiming = {
  turnId: string
  /** When the turn started (ms); null when Meta sent no time. */
  startedAtMs: number | null
}

const qualifies = (reply: ReplyTiming, turn: TurnTiming): boolean => {
  if (turn.startedAtMs === null) {
    return false
  }
  if (reply.repliedAtMs !== null) {
    return (
      turn.startedAtMs <= reply.repliedAtMs &&
      turn.startedAtMs >= reply.repliedAtMs - TURN_BEFORE_REPLY_MS
    )
  }
  return (
    turn.startedAtMs >= reply.sentAtMs - TURN_MATCH_MARGIN_MS &&
    turn.startedAtMs <= reply.receivedAtMs + TURN_MATCH_MARGIN_MS
  )
}

/**
 * Matches each reply to the turn that produced it, one-to-one by time, going
 * through the replies in the order they arrived (by Meta's reply time when
 * there is one). A reply with no qualifying
 * unused turn, or with more than one, gets `null`; the turns of an ambiguous
 * reply are set aside so they cannot be handed to a later reply by mistake.
 */
export const matchTurnsToReplies = (
  replies: readonly ReplyTiming[],
  turns: readonly TurnTiming[],
): ReadonlyMap<number, string | null> => {
  const used = new Set<string>()
  const matches = new Map<number, string | null>()
  const inOrder = [...replies].sort(
    (a, b) =>
      (a.repliedAtMs ?? a.receivedAtMs) - (b.repliedAtMs ?? b.receivedAtMs),
  )
  for (const reply of inOrder) {
    const candidates = turns.filter(
      (turn) => !used.has(turn.turnId) && qualifies(reply, turn),
    )
    for (const turn of candidates) {
      used.add(turn.turnId)
    }
    matches.set(
      reply.replyId,
      candidates.length === 1 ? candidates[0].turnId : null,
    )
  }
  return matches
}

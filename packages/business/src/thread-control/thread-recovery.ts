import type {
  ThreadControlEvent,
  ThreadControlState,
  ThreadRecovery,
} from "@chatbotx.io/database/partials"
import { contactInboxAiReplyWatchRepository } from "@chatbotx.io/database/repositories"
import { logger } from "../logger"

/** The slice of a thread's current state the replay rule reads (`resolveCurrentState`). */
type ReplayableThreadState = {
  state: ThreadControlState
  lastEvent: ThreadControlEvent | null
  recovery: ThreadRecovery | null
}

/**
 * Whether a customer message may be replayed to the bot: the thread is `owned`,
 * the last event is our own take, and that take was an AUTOMATIC one
 * (`threadRecovery` set). The previous owner does not matter: an unknown or
 * non-AI previous owner replays too, which is what "unclear: take it back"
 * means. Any later transition clears `threadRecovery` (a human's take, a
 * `control_taken`, a standby delivery), so a replay never outlives its take.
 * `expectedTakenVersion` pins the replay to the thread version a job took.
 */
export const canReplayAfterAutoTake = (
  current: ReplayableThreadState | null,
  expectedTakenVersion?: string | null,
): boolean => {
  if (
    current?.state !== "owned" ||
    current.lastEvent !== "taken" ||
    current.recovery === null
  ) {
    return false
  }
  return (
    expectedTakenVersion === undefined ||
    current.recovery.takenThreadControlUpdatedAt === expectedTakenVersion
  )
}

/** Rows cleared per statement; each batch is one keyset step over the AI-held partial index. */
export const CLEAR_INFERRED_LABELS_BATCH_SIZE = 500
/** A hard stop for one call, so a huge inbox never turns an audience change into an endless loop. */
export const CLEAR_INFERRED_LABELS_MAX_BATCHES = 200

/**
 * Forgets the owner labels of an inbox that were only GUESSED while the agent
 * answered everyone: after the audience or the test list changed, those
 * guesses no longer describe who answers which customer. The label goes back to
 * unknown (role, source and time NULL), which the evidence rule reads as "unclear:
 * take it back", exactly what a guess of the AI agent decided too. Labels that
 * Meta or our own action established are never touched.
 *
 * Bounded and indexed: the predicate (standby + `ai_agent` + inferred) is served
 * by the partial index of AI-held threads, in id-ordered batches of
 * `CLEAR_INFERRED_LABELS_BATCH_SIZE`, never a scan of the table. Returns how many
 * labels were cleared.
 */
export const clearInferredOwnerLabels = async (input: {
  workspaceId: string
  inboxId: string
}): Promise<number> => {
  let cleared = 0
  let afterId: string | undefined
  for (let batch = 0; batch < CLEAR_INFERRED_LABELS_MAX_BATCHES; batch += 1) {
    const ids =
      await contactInboxAiReplyWatchRepository.clearInferredOwnerLabels({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        afterId,
        limit: CLEAR_INFERRED_LABELS_BATCH_SIZE,
      })
    cleared += ids.length
    if (ids.length < CLEAR_INFERRED_LABELS_BATCH_SIZE) {
      return cleared
    }
    afterId = ids.reduce((max, id) => (BigInt(id) > BigInt(max) ? id : max))
  }
  logger.warn(
    { inboxId: input.inboxId, cleared },
    "Stopped clearing inferred owner labels after the batch limit; the rest are cleared by the next change",
  )
  return cleared
}

/**
 * A person took the thread (a take with no recovery reason): a `pending` or
 * `flagged` "no reply seen" watch no longer waits on anyone. Cleared with a
 * generation bump, so a queued job of the old generation goes stale. The watch
 * columns are generic ContactInbox columns, so this stays channel-agnostic. The
 * take already happened, so a failure here is logged and never fails it.
 */
export const clearWatchAfterHumanTake = async (input: {
  workspaceId: string
  contactInboxId: string
}): Promise<void> => {
  try {
    await contactInboxAiReplyWatchRepository.clear({
      id: input.contactInboxId,
      workspaceId: input.workspaceId,
      fromOutcomes: ["pending", "flagged"],
    })
  } catch (err) {
    logger.warn(
      { err, contactInboxId: input.contactInboxId },
      "Could not clear the reply watch after a take",
    )
  }
}

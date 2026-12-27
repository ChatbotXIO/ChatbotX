import { BROADCAST_STATE_CHANGE_COOLDOWN_MS } from "@chatbotx.io/database/partials"
import { casStore } from "@chatbotx.io/redis"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"

/**
 * Runs a state change (stop, resume, move to draft) unless the broadcast's
 * previous one was less than `BROADCAST_STATE_CHANGE_COOLDOWN_MS` ago. The
 * mark is taken first, with one atomic `SET NX PX`, so two concurrent requests
 * cannot both pass a check-then-set; a change that then fails gives its own
 * mark back (compare-and-delete on a unique token, so a slow request never
 * deletes a newer request's mark), and a refused change does not block the
 * next try. Redis being
 * unavailable allows the change (logged).
 */
export const withBroadcastStateChangeCooldown = async <Result>(
  broadcastId: string,
  change: () => Promise<Result>,
): Promise<Result> => {
  const key = `broadcast-state-change:${broadcastId}`
  const mark = { token: crypto.randomUUID() }
  let isMarked = false
  try {
    isMarked = await casStore.setIfAbsent(
      key,
      mark,
      BROADCAST_STATE_CHANGE_COOLDOWN_MS,
    )
  } catch (error) {
    logger.warn(
      { err: error, broadcastId },
      "Could not check the broadcast state change cooldown: allowing the change",
    )
    return await change()
  }
  if (!isMarked) {
    throw new ChatbotXException(
      "The broadcast status was changed a moment ago. Try again in a few seconds.",
      "broadcastStateChangeCooldown",
    )
  }
  try {
    return await change()
  } catch (error) {
    await casStore
      .compareAndDelete(key, mark)
      .catch((releaseError: unknown) => {
        logger.warn(
          { err: releaseError, broadcastId },
          "Could not release the broadcast state change cooldown",
        )
      })
    throw error
  }
}

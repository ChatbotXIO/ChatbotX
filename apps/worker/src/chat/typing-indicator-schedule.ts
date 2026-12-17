import {
  ChatJobAction,
  type ChatJobSendTyping,
  chatQueue,
} from "@chatbotx.io/worker-config"
import { sendTypingToChannel } from "./handlers/send-message"

/** Safety margin kept before a fixed-lifetime indicator lapses, capped at 5 s. */
const MAX_REFRESH_MARGIN_MS = 5000
const REFRESH_MARGIN_RATIO = 5

/** When the indicator shown now must be sent again, or nothing if it lasts to the deadline. */
function nextRefreshAt(
  expiresAfterMs: number,
  expiresAt: number,
): number | undefined {
  const shownAt = Date.now()
  if (shownAt + expiresAfterMs >= expiresAt) {
    return
  }
  const margin = Math.min(
    MAX_REFRESH_MARGIN_MS,
    Math.floor(expiresAfterMs / REFRESH_MARGIN_RATIO),
  )
  return shownAt + expiresAfterMs - margin
}

/**
 * Shows typing, then enqueues the next refresh when the channel hides it
 * before `data.expiresAt`. The chat worker runs that job through here again,
 * so the chain ends at the deadline. Without `expiresAt` typing is shown once.
 */
export async function showTyping(
  data: ChatJobSendTyping["data"],
): Promise<void> {
  const expiresAfterMs = await sendTypingToChannel(data)
  if (expiresAfterMs === undefined || data.expiresAt === undefined) {
    return
  }
  const runAt = nextRefreshAt(expiresAfterMs, data.expiresAt)
  if (runAt === undefined) {
    return
  }
  await chatQueue.add(
    ChatJobAction.sendTyping,
    { type: ChatJobAction.sendTyping, data: { ...data, typing: true } },
    {
      delay: Math.max(0, runAt - Date.now()),
      attempts: 1,
      removeOnComplete: true,
    },
  )
}

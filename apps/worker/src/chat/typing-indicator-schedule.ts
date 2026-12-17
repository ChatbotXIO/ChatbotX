import type { TypingIndicatorLifetime } from "@chatbotx.io/sdk"
import {
  ChatJobAction,
  type ChatJobSendTyping,
  chatQueue,
} from "@chatbotx.io/worker-config"

/** Safety margin kept before a fixed-lifetime indicator lapses, capped at 5 s. */
const MAX_REFRESH_MARGIN_MS = 5000
const REFRESH_MARGIN_RATIO = 5

export type TypingRefreshData = Omit<ChatJobSendTyping["data"], "typing"> & {
  /** When the wait ends: a refresh that runs later is skipped. */
  expiresAt: number
}

type ScheduleInput = {
  /** How long the indicator just shown stays visible. */
  lifetime: TypingIndicatorLifetime
  data: TypingRefreshData
}

/** When the indicator shown now must be sent again, or nothing if it lasts to the deadline. */
function nextRefreshAt(
  lifetime: TypingIndicatorLifetime,
  expiresAt: number,
): number | undefined {
  // The channel hides a requested-duration indicator by itself.
  if (lifetime.kind !== "expiresAfter") {
    return
  }
  const { visibleForMs } = lifetime
  const shownAt = Date.now()
  if (shownAt + visibleForMs >= expiresAt) {
    return
  }
  const margin = Math.min(
    MAX_REFRESH_MARGIN_MS,
    Math.floor(visibleForMs / REFRESH_MARGIN_RATIO),
  )
  return shownAt + visibleForMs - margin
}

/**
 * Enqueue the next refresh of a typing indicator that expires on its own. The
 * chat worker schedules the one after it, so the chain ends at `expiresAt`.
 */
export async function scheduleTypingRefresh({
  lifetime,
  data,
}: ScheduleInput): Promise<void> {
  const runAt = nextRefreshAt(lifetime, data.expiresAt)
  if (runAt === undefined) {
    return
  }
  await chatQueue.add(
    ChatJobAction.sendTyping,
    {
      type: ChatJobAction.sendTyping,
      data: { ...data, typing: true },
    },
    {
      delay: Math.max(0, runAt - Date.now()),
      attempts: 1,
      removeOnComplete: true,
    },
  )
}

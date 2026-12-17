"use client"

import { useEffect, useReducer } from "react"
import type { ConversationResource } from "../schema/resource"

/** `setTimeout` fires immediately for a delay above 2^31 - 1 ms (about 24.8 days). */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/**
 * Re-renders the caller when a timed bot pause ends, so every control that
 * reads `isConversationActive` (the "Bot is active" bar, the header's resume
 * icon) switches at the same moment without waiting for another update.
 */
export function useRerenderAtBotResume(
  conversation: Pick<ConversationResource, "botEnabled" | "botResumeAt"> | null,
): void {
  const [tick, refresh] = useReducer((count: number) => count + 1, 0)
  const botEnabled = conversation?.botEnabled ?? true
  const resumeAt = conversation?.botResumeAt
    ? new Date(conversation.botResumeAt).getTime()
    : null

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-arms the timer after a clamped (very long) delay
  useEffect(() => {
    if (botEnabled || resumeAt === null) {
      return
    }
    const delay = resumeAt - Date.now()
    if (delay <= 0) {
      return
    }
    // One millisecond past `botResumeAt`, so `isPast` is already true when it fires.
    const timer = setTimeout(refresh, Math.min(delay + 1, MAX_TIMEOUT_MS))
    return () => clearTimeout(timer)
  }, [botEnabled, resumeAt, tick])
}

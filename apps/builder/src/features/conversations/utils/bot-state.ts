import type { ConversationModel } from "@chatbotx.io/database/types"
import { isPast } from "date-fns"

export function isConversationActive(
  conversation: Pick<ConversationModel, "botEnabled" | "botResumeAt">,
): boolean {
  if (conversation.botEnabled) {
    return true
  }

  if (!conversation.botResumeAt) {
    return false
  }

  return isPast(new Date(conversation.botResumeAt))
}

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * Time left until a bot resumes as its two most significant non-zero units
 * (`2d 3h`, `5h 12m`, `7m`); at least one minute, since the label refreshes
 * once a minute.
 */
export function botResumeCountdown(msLeft: number) {
  const totalMinutes = Math.max(1, Math.ceil(msLeft / MINUTE_MS))
  const days = Math.floor(totalMinutes / (DAY_MS / MINUTE_MS))
  const hours = Math.floor((totalMinutes % (DAY_MS / MINUTE_MS)) / 60)
  const minutes = totalMinutes % 60
  return [
    { unit: "days" as const, count: days },
    { unit: "hours" as const, count: hours },
    { unit: "minutes" as const, count: minutes },
  ]
    .filter((part) => part.count > 0)
    .slice(0, 2)
}

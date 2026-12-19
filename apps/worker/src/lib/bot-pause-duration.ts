import baseLogger from "@chatbotx.io/logger"
import {
  type BotPauseDuration,
  botPauseDurationSchema,
} from "@chatbotx.io/utils/conversation"

/**
 * A stored optional pause length, validated at read time. A value that no
 * longer parses falls back to the default pause (`undefined`) rather than
 * leaving the conversation with the bot still answering.
 */
export const botPauseDurationOf = (
  stored: unknown,
): BotPauseDuration | undefined => {
  const parsed = botPauseDurationSchema
    .optional()
    .safeParse(stored ?? undefined)
  if (parsed.success) {
    return parsed.data
  }
  baseLogger.warn(
    { err: parsed.error },
    "Ignoring an invalid stored botPauseDuration",
  )
  return
}

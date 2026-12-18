import {
  commentReplyRulesSchema,
  commentScheduleTimeSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

/**
 * Request fields every comment automation channel shares: the daily active
 * window and the reply rules. Optional, never defaulted — the update schemas
 * are these made `.partial()`, and a default would reset the stored value on
 * every PATCH that left it out.
 */
export const commentAutomationSharedRequestFields = {
  startTime: commentScheduleTimeSchema
    .nullable()
    .optional()
    .describe(
      "Daily start of the active window, `HH:mm` in the workspace timezone. Set together with `endTime`; outside the window comments are not answered. A window past midnight (e.g. `22:00`-`06:00`) works. `null` (both) means always on.",
    ),
  endTime: commentScheduleTimeSchema
    .nullable()
    .optional()
    .describe(
      "Daily end of the active window, `HH:mm` in the workspace timezone. See `startTime`.",
    ),
  replyRules: commentReplyRulesSchema.optional(),
}

/** The same fields as they come back on a read. */
export const commentAutomationSharedResourceFields = {
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  replyRules: commentReplyRulesSchema,
}

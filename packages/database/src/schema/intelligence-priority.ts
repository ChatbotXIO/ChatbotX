import { pgEnum } from "drizzle-orm/pg-core"
import { intelligencePriority } from "../partials/conversation-intelligence"

/**
 * Shared by CustomerIssue and ConversationEpisode. Its own module so neither
 * table file imports the other just for the enum (they reference each other).
 */
export const issuePriorityEnum = pgEnum(
  "customerIssuePriority",
  intelligencePriority.options as [
    (typeof intelligencePriority.options)[number],
    ...(typeof intelligencePriority.options)[number][],
  ],
)

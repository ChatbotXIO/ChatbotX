import { sql } from "drizzle-orm"

/**
 * Relational-query form of the canonical raw-SQL unread predicate in
 * `packages/database/src/queries/contact-filter/index.ts` (around line 666).
 * Keep both representations in sync when the unread definition changes.
 */
export const conversationUnreadWhere = {
  OR: [
    {
      agentLastReadAt: { isNull: true },
      lastActivityAt: { isNotNull: true },
    },
    { lastActivityAt: { gt: sql`"agentLastReadAt"` } },
  ],
} satisfies Record<string, unknown>

/**
 * Relational-query form of "the contact wrote and no human has answered since":
 * `contactRepliedAt IS NOT NULL AND (adminRepliedAt IS NULL OR contactRepliedAt
 * > adminRepliedAt)`. A conversation a human never replied to matches; one with
 * no contact message does not. Compose it under `AND`, because its own `OR`
 * would collide with the keyset cursor's.
 */
export const conversationUnrepliedWhere = {
  contactRepliedAt: { isNotNull: true },
  OR: [
    { adminRepliedAt: { isNull: true } },
    { contactRepliedAt: { gt: sql`"adminRepliedAt"` } },
  ],
} satisfies Record<string, unknown>

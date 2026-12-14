import { and, eq, gte, inArray, lt, or, type SQL } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import type { AttachmentParent } from "../../../repositories/message/message-repository"
import { attachmentModel } from "../shard-schema"

// A row stamped by Postgres carries microseconds a JS Date cannot hold, so a
// row key read back into JS no longer equals the stored value. Match the whole
// millisecond instead: still a range on the partition column (one chunk), and
// the id next to it keeps the match unique.
export const matchesCreatedAt = (column: PgColumn, at: Date): SQL | undefined =>
  and(gte(column, at), lt(column, new Date(at.getTime() + 1)))

/**
 * An attachment is recorded at or after its message; the slack covers the few
 * milliseconds a Messenger attachment webhook can be stamped before its message
 * (production: at most 6 ms). There is no upper bound: a call recording or a
 * replaced attachment arrives days later.
 */
export const ATTACHMENT_CREATED_AT_MARGIN_MS = 60_000

/**
 * The one predicate that selects the attachments of a set of messages, shared
 * by the rows query and the counts query. `Attachment` is a hypertable chunked
 * by its own `createdAt` and compressed per (workspaceId, conversationId), so
 * the lower `createdAt` bound lets the planner skip old chunks and the two
 * scope keys let it filter compressed batches. The scope is also the tenant
 * boundary: an attachment carrying another workspace's message id never matches.
 * The (messageId, messageCreatedAt) pairs stay the match.
 */
export const attachmentsOfMessagesWhere = (
  messages: AttachmentParent[],
): SQL => {
  const oldest = messages.reduce(
    (min, message) => Math.min(min, message.createdAt.getTime()),
    Number.POSITIVE_INFINITY,
  )
  // `and` is only undefined for no conditions; there are always some here.
  return and(
    inArray(attachmentModel.workspaceId, [
      ...new Set(messages.map((message) => message.workspaceId)),
    ]),
    inArray(attachmentModel.conversationId, [
      ...new Set(messages.map((message) => message.conversationId)),
    ]),
    gte(
      attachmentModel.createdAt,
      new Date(oldest - ATTACHMENT_CREATED_AT_MARGIN_MS),
    ),
    or(
      ...messages.map((message) =>
        and(
          eq(attachmentModel.messageId, message.id),
          // The whole millisecond: a parent time kept with microseconds still matches.
          matchesCreatedAt(attachmentModel.messageCreatedAt, message.createdAt),
        ),
      ),
    ),
  ) as SQL
}

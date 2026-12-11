import { minIdAtOrAfter } from "@chatbotx.io/utils"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  lt,
} from "../../client"
import { conversationModel } from "../../schema"

/**
 * How far past the cutoff the id bound reaches. An id embeds the time it was
 * minted and `createdAt` is taken at the same insert, so they differ only by
 * clock skew and insert latency, far below this margin.
 */
const ID_BOUND_MARGIN_MS = 60 * 60 * 1000

/**
 * One keyset batch of the `firstCustomerMessageAt` backfill: conversations of
 * every workspace created before `cutoff`, ascending by primary key and
 * strictly after `afterConversationId` (`null` starts the walk). No condition
 * on the marker: a value the live writer stamped too late is corrected like an
 * unknown one (`LEAST` makes revisiting safe). Rows carry the workspace id so
 * the caller can group the batch; a conversation without a contact message is
 * passed over by the cursor like any other. `createdAt` is filtered, never
 * derived from the id. A second, id-only bound (`id < minIdAtOrAfter(cutoff +
 * margin)`) keeps the primary-key range finite: a row above it was created more
 * than the margin after the cutoff, so it is the live writers' and the last
 * batch never scans every newer conversation to find none.
 */
export async function listConversationsCreatedBefore(
  params: {
    afterConversationId: string | null
    cutoff: Date
    limit: number
  },
  tx: DatabaseClient = db,
): Promise<{ id: string; workspaceId: string }[]> {
  const { afterConversationId, cutoff, limit } = params
  return await tx
    .select({
      id: conversationModel.id,
      workspaceId: conversationModel.workspaceId,
    })
    .from(conversationModel)
    .where(
      and(
        lt(conversationModel.createdAt, cutoff),
        lt(
          conversationModel.id,
          minIdAtOrAfter(new Date(cutoff.getTime() + ID_BOUND_MARGIN_MS)),
        ),
        afterConversationId
          ? gt(conversationModel.id, afterConversationId)
          : undefined,
      ),
    )
    .orderBy(asc(conversationModel.id))
    .limit(limit)
}

/**
 * The earliest contact message of a conversation, read under the row lock
 * (`FOR NO KEY UPDATE`, the one the next UPDATE of the row takes anyway) so the
 * value cannot move between this read and the writer's own UPDATE. `undefined`
 * when the conversation is not in the workspace.
 */
export async function lockFirstCustomerMessage(
  params: { conversationId: string; workspaceId: string },
  tx: DatabaseClient,
): Promise<{ firstCustomerMessageAt: Date | null } | undefined> {
  const [row] = await tx
    .select({
      firstCustomerMessageAt: conversationModel.firstCustomerMessageAt,
    })
    .from(conversationModel)
    .where(
      and(
        eq(conversationModel.id, params.conversationId),
        eq(conversationModel.workspaceId, params.workspaceId),
      ),
    )
    .for("no key update")
  return row
}

/**
 * The conversations of one workspace, among `rows`, whose marker is unknown or
 * later than the proposed earliest contact message: the only ones a backfill
 * has to write. Reading them first keeps the run from rewriting a row that is
 * already correct (an UPDATE with an unchanged value still creates a new row
 * version, bloats the table and fires the write-ahead log). A live writer that
 * lowers a marker between this read and the write only makes the write a no-op
 * (`LEAST`), never a wrong one.
 */
export async function filterConversationsNeedingFirstCustomerMessage(
  params: {
    workspaceId: string
    rows: { conversationId: string; createdAt: Date }[]
  },
  tx: DatabaseClient = db,
): Promise<{ conversationId: string; createdAt: Date }[]> {
  if (params.rows.length === 0) {
    return []
  }
  const stored = await tx
    .select({
      id: conversationModel.id,
      firstCustomerMessageAt: conversationModel.firstCustomerMessageAt,
    })
    .from(conversationModel)
    .where(
      and(
        eq(conversationModel.workspaceId, params.workspaceId),
        inArray(
          conversationModel.id,
          params.rows.map((row) => row.conversationId),
        ),
      ),
    )
  const storedById = new Map(
    stored.map((row) => [row.id, row.firstCustomerMessageAt]),
  )
  return params.rows.filter((row) => {
    const current = storedById.get(row.conversationId)
    // Not in the workspace: nothing to write. Unknown or later: write.
    return (
      current !== undefined &&
      (current === null || current.getTime() > row.createdAt.getTime())
    )
  })
}

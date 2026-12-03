import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "../../client"
import type { AiReplyWatchOutcome } from "../../partials/thread-control"
import { contactInboxModel, inboxModel } from "../../schema"
import type { ContactInboxModel } from "../../types"

/**
 * The "no reply seen" watch on a contact inbox (Meta Business Agent test-only
 * mode). Every transition is a compare-and-set in the WHERE clause on
 * `aiReplyWatchGeneration` (and, where it matters, the outcome), so duplicate,
 * late and concurrent callers can never apply one change twice: the loser gets
 * `null`. Every per-inbox query is bound to the inbox's workspace through the
 * owning Inbox and goes through the partial index
 * `ContactInbox_inboxId_aiReplyWatchOutcome_idx`; the two sweeps across every
 * inbox (`listStalePending`, `clearExpiredAutoTaken`) go through the partial
 * index `ContactInbox_aiReplyWatchOutcome_since_id_idx`. Both hold only rows
 * whose outcome is set, so none of them scans the table.
 *
 * Not in `contactInboxRepository`: that file is already past the size limit.
 */

type WatchScope = {
  id: string
  workspaceId: string
}

const inWorkspace = (tx: DatabaseClient, workspaceId: string): SQL =>
  exists(
    tx
      .select({ one: sql`1` })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.id, contactInboxModel.inboxId),
          eq(inboxModel.workspaceId, workspaceId),
        ),
      ),
  )

/** Outcomes a new unanswered burst may start a watch from. */
const AI_REPLY_WATCH_ARMABLE_OUTCOMES = [
  "autoTaken",
  "flagged",
] as const satisfies readonly AiReplyWatchOutcome[]

type ArmAiReplyWatchInput = WatchScope & {
  /** The generation the caller read; `null` when the row never had a watch. */
  expectedGeneration: number | null
  /** The time the first unanswered inbound arrived (the provider's time). */
  since: Date
  /** The first unanswered inbound: the message a take replays. */
  messageId: string
}

type ClearAiReplyWatchInput = WatchScope & {
  /** The outcomes the clear applies to; any other outcome is left alone. */
  fromOutcomes: readonly AiReplyWatchOutcome[]
  /** Only while the stored generation still is this one. */
  expectedGeneration?: number
  /**
   * Only while the watch started strictly BEFORE this time: a reply stamped
   * at or before the watch's start never answers it.
   */
  repliedAfterSince?: Date
  /** Keep this time in `aiReplyWatchSince` (the answering reply's) instead of clearing it. */
  keepSinceAs?: Date
}

type SettleAiReplyWatchInput = WatchScope & {
  expectedGeneration: number
  outcome: Extract<AiReplyWatchOutcome, "autoTaken" | "flagged">
}

type AiReplyWatchCounts = {
  pending: number
  autoTaken: number
  flagged: number
}

type ListAiReplyWatchesInput = {
  workspaceId: string
  inboxId: string
  outcomes: readonly AiReplyWatchOutcome[]
  /** An `autoTaken` row counts only while its watch started at or after this time. */
  autoTakenSince: Date
  /** Keyset cursor: the last contact inbox id of the previous page. */
  afterId?: string
  limit: number
}

type ListStalePendingInput = {
  /** Watches armed before this time that still are `pending`. */
  armedBefore: Date
  afterId?: string
  limit: number
}

type ClearInferredOwnerLabelsInput = {
  workspaceId: string
  inboxId: string
  afterId?: string
  limit: number
}

/** The watch columns the sweep and the listings read. */
export type AiReplyWatchRow = Pick<
  ContactInboxModel,
  | "id"
  | "inboxId"
  | "contactId"
  | "aiReplyWatchSince"
  | "aiReplyWatchMessageId"
  | "aiReplyWatchGeneration"
  | "aiReplyWatchOutcome"
>

const watchRowColumns = {
  id: contactInboxModel.id,
  inboxId: contactInboxModel.inboxId,
  contactId: contactInboxModel.contactId,
  aiReplyWatchSince: contactInboxModel.aiReplyWatchSince,
  aiReplyWatchMessageId: contactInboxModel.aiReplyWatchMessageId,
  aiReplyWatchGeneration: contactInboxModel.aiReplyWatchGeneration,
  aiReplyWatchOutcome: contactInboxModel.aiReplyWatchOutcome,
}

/** The retention sweep reads `autoTaken` rows only; the rest of the outcomes stay. */
const AUTO_TAKEN: AiReplyWatchOutcome = "autoTaken"

export const contactInboxAiReplyWatchRepository = {
  /**
   * Starts a watch: from no watch, or from an earlier `autoTaken`/`flagged`
   * outcome (a new unanswered burst), and only while the stored generation is
   * the one the caller read. A `pending` watch is never re-armed. Bumps the
   * generation, which the caller puts in its job id. `null` = lost the race.
   */
  async arm(
    input: ArmAiReplyWatchInput,
    tx: DatabaseClient = db,
  ): Promise<ContactInboxModel | null> {
    const generation = input.expectedGeneration
    const [row] = await tx
      .update(contactInboxModel)
      .set({
        aiReplyWatchOutcome: "pending",
        aiReplyWatchSince: input.since,
        aiReplyWatchMessageId: input.messageId,
        aiReplyWatchGeneration: (generation ?? 0) + 1,
      })
      .where(
        and(
          eq(contactInboxModel.id, input.id),
          inWorkspace(tx, input.workspaceId),
          sql`${contactInboxModel.aiReplyWatchGeneration} IS NOT DISTINCT FROM ${generation}`,
          or(
            isNull(contactInboxModel.aiReplyWatchOutcome),
            inArray(
              contactInboxModel.aiReplyWatchOutcome,
              AI_REPLY_WATCH_ARMABLE_OUTCOMES.slice(),
            ),
          ),
          // A reply already answered everything up to its own time (a cleared
          // row keeps that time in `aiReplyWatchSince`): a message at or before
          // it, e.g. a duplicate delivery, never starts a watch.
          or(
            isNull(contactInboxModel.aiReplyWatchSince),
            lt(contactInboxModel.aiReplyWatchSince, input.since),
          ),
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * A qualifying reply, applied in ONE statement whatever the row looks like
   * now (no read of the outcome first, so a watch armed a moment ago cannot be
   * missed):
   * - a `pending`/`flagged` watch that started strictly BEFORE the reply is
   *   cleared (outcome and message back to NULL, generation bumped so its job
   *   goes stale) and `aiReplyWatchSince` keeps the reply's time;
   * - with no watch, only the reply's time is remembered in `aiReplyWatchSince`
   *   (forward only), so the message it answered can never arm a watch later;
   * - an `autoTaken` row, or a reply at or before the watch's start, changes
   *   nothing.
   * `null` = nothing matched or nothing changed.
   */
  async recordReply(
    input: WatchScope & { repliedAt: Date },
    tx: DatabaseClient = db,
  ): Promise<ContactInboxModel | null> {
    const repliedAt = sql.param(
      input.repliedAt,
      contactInboxModel.aiReplyWatchSince,
    )
    const outcome = contactInboxModel.aiReplyWatchOutcome
    const since = contactInboxModel.aiReplyWatchSince
    const isLiveBeforeReply = sql`(${outcome} IN ('pending', 'flagged') AND ${since} < ${repliedAt})`
    const isUnwatchedBeforeReply = sql`(${outcome} IS NULL AND (${since} IS NULL OR ${since} < ${repliedAt}))`
    const [row] = await tx
      .update(contactInboxModel)
      .set({
        aiReplyWatchOutcome: sql`CASE WHEN ${isLiveBeforeReply} THEN NULL ELSE ${outcome} END`,
        aiReplyWatchSince: sql`CASE WHEN ${isLiveBeforeReply} OR ${isUnwatchedBeforeReply} THEN ${repliedAt} ELSE ${since} END`,
        aiReplyWatchMessageId: sql`CASE WHEN ${isLiveBeforeReply} THEN NULL ELSE ${contactInboxModel.aiReplyWatchMessageId} END`,
        aiReplyWatchGeneration: sql`CASE WHEN ${isLiveBeforeReply} THEN COALESCE(${contactInboxModel.aiReplyWatchGeneration}, 0) + 1 ELSE ${contactInboxModel.aiReplyWatchGeneration} END`,
      })
      .where(
        and(
          eq(contactInboxModel.id, input.id),
          inWorkspace(tx, input.workspaceId),
          sql`(${isLiveBeforeReply} OR ${isUnwatchedBeforeReply})`,
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Clears a watch (outcome and the message it pointed at go back to NULL) and
   * bumps the generation, so a queued job of the old generation is stale. Used
   * by a late qualifying reply, a handover to us, a human take, and a job whose
   * eligibility no longer holds. `null` = nothing matched (already cleared).
   * `repliedAt` (a qualifying reply) keeps that time in `aiReplyWatchSince`
   * instead of NULL, so the message it answered cannot arm a new watch.
   */
  async clear(
    input: ClearAiReplyWatchInput,
    tx: DatabaseClient = db,
  ): Promise<ContactInboxModel | null> {
    const [row] = await tx
      .update(contactInboxModel)
      .set({
        aiReplyWatchOutcome: null,
        aiReplyWatchSince: input.keepSinceAs ?? null,
        aiReplyWatchMessageId: null,
        aiReplyWatchGeneration: sql`COALESCE(${contactInboxModel.aiReplyWatchGeneration}, 0) + 1`,
      })
      .where(
        and(
          eq(contactInboxModel.id, input.id),
          inWorkspace(tx, input.workspaceId),
          inArray(
            contactInboxModel.aiReplyWatchOutcome,
            input.fromOutcomes.slice(),
          ),
          input.expectedGeneration === undefined
            ? undefined
            : eq(
                contactInboxModel.aiReplyWatchGeneration,
                input.expectedGeneration,
              ),
          input.repliedAfterSince === undefined
            ? undefined
            : lt(contactInboxModel.aiReplyWatchSince, input.repliedAfterSince),
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Ends a `pending` watch with its outcome (`autoTaken` after the take and the
   * replay, `flagged` when a take is not allowed), only for the generation the
   * job was queued for. The generation is NOT bumped: the job id still names it.
   */
  async settle(
    input: SettleAiReplyWatchInput,
    tx: DatabaseClient = db,
  ): Promise<ContactInboxModel | null> {
    const [row] = await tx
      .update(contactInboxModel)
      .set({ aiReplyWatchOutcome: input.outcome })
      .where(
        and(
          eq(contactInboxModel.id, input.id),
          inWorkspace(tx, input.workspaceId),
          eq(contactInboxModel.aiReplyWatchOutcome, "pending"),
          eq(
            contactInboxModel.aiReplyWatchGeneration,
            input.expectedGeneration,
          ),
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Retention: clears one bounded batch of `autoTaken` watches that started
   * before `startedBefore`. Not scoped to a workspace (a sweep over every
   * inbox): it range-scans `ContactInbox_aiReplyWatchOutcome_since_id_idx` in
   * its own `(since, id)` order, so a batch reads only expired rows. Returns the
   * number cleared, so the caller loops until a batch comes back short.
   */
  async clearExpiredAutoTaken(
    input: { startedBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const due = tx
      .select({ id: contactInboxModel.id })
      .from(contactInboxModel)
      .where(
        and(
          eq(contactInboxModel.aiReplyWatchOutcome, AUTO_TAKEN),
          lt(contactInboxModel.aiReplyWatchSince, input.startedBefore),
        ),
      )
      .orderBy(
        asc(contactInboxModel.aiReplyWatchSince),
        asc(contactInboxModel.id),
      )
      .limit(input.limit)
      .for("update", { skipLocked: true })
    const rows = await tx
      .update(contactInboxModel)
      .set({
        aiReplyWatchOutcome: null,
        aiReplyWatchSince: null,
        aiReplyWatchMessageId: null,
        aiReplyWatchGeneration: sql`COALESCE(${contactInboxModel.aiReplyWatchGeneration}, 0) + 1`,
      })
      .where(
        and(
          inArray(contactInboxModel.id, due),
          eq(contactInboxModel.aiReplyWatchOutcome, AUTO_TAKEN),
        ),
      )
      .returning({ id: contactInboxModel.id })

    return rows.length
  },

  /** Watches per outcome for one inbox: one grouped read of the partial index. */
  async countByOutcome(
    input: {
      workspaceId: string
      inboxId: string
      autoTakenSince: Date
    },
    tx: DatabaseClient = db,
  ): Promise<AiReplyWatchCounts> {
    const rows = await tx
      .select({
        outcome: contactInboxModel.aiReplyWatchOutcome,
        count: sql<number>`count(*)::int`,
      })
      .from(contactInboxModel)
      .where(
        and(
          eq(contactInboxModel.inboxId, input.inboxId),
          isNotNull(contactInboxModel.aiReplyWatchOutcome),
          inWorkspace(tx, input.workspaceId),
          or(
            sql`${contactInboxModel.aiReplyWatchOutcome} <> 'autoTaken'`,
            gte(contactInboxModel.aiReplyWatchSince, input.autoTakenSince),
          ),
        ),
      )
      .groupBy(contactInboxModel.aiReplyWatchOutcome)

    const counts: AiReplyWatchCounts = { pending: 0, autoTaken: 0, flagged: 0 }
    for (const row of rows) {
      if (row.outcome) {
        counts[row.outcome] = row.count
      }
    }
    return counts
  },

  /** One keyset page (by contact inbox id) of the inbox's watches with one of `outcomes`. */
  async listByOutcome(
    input: ListAiReplyWatchesInput,
    tx: DatabaseClient = db,
  ): Promise<AiReplyWatchRow[]> {
    return await tx
      .select(watchRowColumns)
      .from(contactInboxModel)
      .where(
        and(
          eq(contactInboxModel.inboxId, input.inboxId),
          inArray(
            contactInboxModel.aiReplyWatchOutcome,
            input.outcomes.slice(),
          ),
          inWorkspace(tx, input.workspaceId),
          or(
            sql`${contactInboxModel.aiReplyWatchOutcome} <> 'autoTaken'`,
            gte(contactInboxModel.aiReplyWatchSince, input.autoTakenSince),
          ),
          input.afterId === undefined
            ? undefined
            : gt(contactInboxModel.id, input.afterId),
        ),
      )
      .orderBy(asc(contactInboxModel.id))
      .limit(input.limit)
  },

  /**
   * One keyset page of `pending` watches armed before `armedBefore`: the
   * recovery sweep's candidates for "has no job" (the caller asks the queue).
   * Range-scans `ContactInbox_aiReplyWatchOutcome_since_id_idx` (only stale
   * `pending` rows, a set that is empty unless a job was lost), then orders that
   * set by id for the keyset.
   */
  async listStalePending(
    input: ListStalePendingInput,
    tx: DatabaseClient = db,
  ): Promise<AiReplyWatchRow[]> {
    return await tx
      .select(watchRowColumns)
      .from(contactInboxModel)
      .where(
        and(
          eq(contactInboxModel.aiReplyWatchOutcome, "pending"),
          lt(contactInboxModel.aiReplyWatchSince, input.armedBefore),
          input.afterId === undefined
            ? undefined
            : gt(contactInboxModel.id, input.afterId),
        ),
      )
      .orderBy(asc(contactInboxModel.id))
      .limit(input.limit)
  },

  /**
   * Clears one bounded batch of owner labels that were only inferred while the
   * agent answered everyone (`inferredLiveEveryone`): the owner role, its source
   * and its time go back to NULL ("unknown"). Only an inferred label is ever
   * written for a thread the AI holds (standby + `ai_agent`), so the predicate
   * is served by the partial index `ContactInbox_inboxId_id_ai_held_idx`; the
   * statement re-checks the label, so an owner a newer event just set is never
   * overwritten. Rows another transaction holds are skipped (the next run gets
   * them), so a batch never waits behind a webhook write. Returns the ids
   * cleared, for the caller's keyset loop.
   */
  async clearInferredOwnerLabels(
    input: ClearInferredOwnerLabelsInput,
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const inferred = and(
      eq(contactInboxModel.threadControlState, "standby"),
      eq(contactInboxModel.threadOwnerRole, "ai_agent"),
      eq(contactInboxModel.threadOwnerRoleSource, "inferredLiveEveryone"),
    )
    const batch = tx
      .select({ id: contactInboxModel.id })
      .from(contactInboxModel)
      .where(
        and(
          eq(contactInboxModel.inboxId, input.inboxId),
          inWorkspace(tx, input.workspaceId),
          inferred,
          input.afterId === undefined
            ? undefined
            : gt(contactInboxModel.id, input.afterId),
        ),
      )
      .orderBy(asc(contactInboxModel.id))
      .limit(input.limit)
      .for("update", { skipLocked: true })
    const rows = await tx
      .update(contactInboxModel)
      .set({
        threadOwnerRole: null,
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
      })
      .where(and(inArray(contactInboxModel.id, batch), inferred))
      .returning({ id: contactInboxModel.id })

    return rows.map((row) => row.id)
  },
}

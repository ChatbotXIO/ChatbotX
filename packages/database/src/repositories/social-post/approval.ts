import type { AiSeriesRunFacts } from "@chatbotx.io/utils/ai-series-schedule"
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  lte,
  type SQL,
  sql,
} from "drizzle-orm"
import type { DatabaseClient } from "../../client"
import type {
  SocialPostApprovalState,
  SocialPostLedgerOutcome,
} from "../../partials/social-post"
import {
  socialPostModel,
  socialPostRecurrenceOccurrenceModel,
} from "../../schema"
import { postColumns } from "./columns"

/** `approvalAllowsPublishing` (partials) for the post a target belongs to, as SQL. `postIdRef` is that target's `socialPostId`. */
export const publishableByApproval = (postIdRef: SQL): SQL =>
  sql`EXISTS (
    SELECT 1 FROM "SocialPost" AS approval_post
    WHERE approval_post."id" = ${postIdRef}
      AND (approval_post."approvalState" IS NULL OR approval_post."approvalState" = 'approved')
  )`

const run = socialPostRecurrenceOccurrenceModel

export const socialPostApprovalRepository = {
  /**
   * Locks the post row of a decision (the same lock `lockPost` takes) and
   * returns what the decision needs. Two people deciding, or a person and the
   * expiry job, queue up here.
   */
  async lockForDecision(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<{
    approvalSlotAt: Date | null
    approvalState: SocialPostApprovalState | null
    updatedAt: Date
  } | null> {
    const [row] = await tx
      .select({
        approvalSlotAt: socialPostModel.approvalSlotAt,
        approvalState: socialPostModel.approvalState,
        updatedAt: socialPostModel.updatedAt,
      })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
      .for("update")
    return row ?? null
  },

  /** The approval state without a lock, for a check that runs before an edit is saved; the locked check in the write is the one that decides. */
  async findState(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<SocialPostApprovalState | null> {
    const [row] = await tx
      .select({ approvalState: socialPostModel.approvalState })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row?.approvalState ?? null
  },

  /** A member moved the planned time of a post waiting for approval: its slot moves with it, so the deadline and the calendar never disagree. The caller holds the post's lock. */
  async setSlot(
    input: { id: string; slotAt: Date; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(socialPostModel)
      .set({ approvalSlotAt: input.slotAt })
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
  },

  /**
   * Deleting a post nobody decided is a discard: its run keeps its place in
   * the history as `rejected` (the run's `socialPostId` goes null with the
   * post). Call it in the transaction that deletes the post.
   */
  async rejectRunOfUndecidedPost(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(run)
      .set({ outcome: "rejected" })
      .where(
        and(
          eq(run.socialPostId, input.id),
          eq(run.workspaceId, input.workspaceId),
          sql`EXISTS (
            SELECT 1 FROM "SocialPost" AS undecided
            WHERE undecided."id" = ${input.id}
              AND undecided."approvalState" IN ('pending', 'expired')
          )`,
        ),
      )
  },

  /**
   * Locks up to `limit` pending posts whose slot has passed, oldest first, on
   * the partial index of pending posts. `SKIP LOCKED`: a post a person is
   * deciding right now is left to them, and two expiry runs never share a row.
   */
  async lockOverdue(
    input: { limit: number; now: Date },
    tx: DatabaseClient,
  ): Promise<{ id: string; workspaceId: string }[]> {
    return await tx
      .select({
        id: socialPostModel.id,
        workspaceId: socialPostModel.workspaceId,
      })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.approvalState, "pending"),
          lte(socialPostModel.approvalSlotAt, input.now),
        ),
      )
      .orderBy(asc(socialPostModel.approvalSlotAt), asc(socialPostModel.id))
      .limit(input.limit)
      .for("update", { skipLocked: true })
  },

  /** The slot and text of a post that is still `pending`; `null` once it was decided, or is gone. */
  async findPending(
    input: { socialPostId: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<{ slotAt: Date; text: string | null } | null> {
    const [row] = await tx
      .select({
        slotAt: socialPostModel.approvalSlotAt,
        text: socialPostModel.text,
      })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.socialPostId),
          eq(socialPostModel.workspaceId, input.workspaceId),
          eq(socialPostModel.approvalState, "pending"),
        ),
      )
      .limit(1)
    return row?.slotAt ? { slotAt: row.slotAt, text: row.text } : null
  },

  /**
   * One page of the posts that wait for a person (`pending`, or `expired`
   * after their slot passed), soonest slot first; `limit` rows plus one to know
   * whether more follow. `pending` reads the partial index (workspace, slot,
   * id). The cursor is the last row's slot (a millisecond instant: slots are
   * written from a `Date`) and id.
   */
  async listAwaiting(
    input: {
      cursor?: { approvalSlotAt: Date; id: string }
      limit: number
      state: Extract<SocialPostApprovalState, "pending" | "expired">
      workspaceId: string
    },
    tx: DatabaseClient,
  ) {
    const conditions: SQL[] = [
      eq(socialPostModel.workspaceId, input.workspaceId),
      eq(socialPostModel.approvalState, input.state),
    ]
    if (input.cursor) {
      conditions.push(
        sql`(${socialPostModel.approvalSlotAt}, ${socialPostModel.id}) > (${input.cursor.approvalSlotAt.toISOString()}::timestamptz, ${input.cursor.id}::bigint)`,
      )
    }
    return await tx
      .select(postColumns())
      .from(socialPostModel)
      .where(and(...conditions))
      .orderBy(asc(socialPostModel.approvalSlotAt), asc(socialPostModel.id))
      .limit(input.limit + 1)
  },

  /** What the runs that wrote these posts said about their product, in one read (`null` when a run named none). */
  async findRunFacts(
    input: { socialPostIds: readonly string[]; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<{ socialPostId: string; writtenFacts: AiSeriesRunFacts }[]> {
    if (input.socialPostIds.length === 0) {
      return []
    }
    const rows = await tx
      .select({
        socialPostId: run.socialPostId,
        writtenFacts: run.writtenFacts,
      })
      .from(run)
      .where(
        and(
          eq(run.workspaceId, input.workspaceId),
          inArray(run.socialPostId, [...input.socialPostIds]),
          isNotNull(run.writtenFacts),
        ),
      )
    return rows.flatMap((row) =>
      row.socialPostId && row.writtenFacts
        ? [{ socialPostId: row.socialPostId, writtenFacts: row.writtenFacts }]
        : [],
    )
  },

  /** Records the decision on the ledger rows of the runs that wrote these posts, in the decision's transaction. */
  async setRunOutcome(
    input: {
      outcome: SocialPostLedgerOutcome
      socialPostIds: readonly string[]
      workspaceId: string
    },
    tx: DatabaseClient,
  ): Promise<void> {
    if (input.socialPostIds.length === 0) {
      return
    }
    await tx
      .update(run)
      .set({ outcome: input.outcome })
      .where(
        and(
          inArray(run.socialPostId, [...input.socialPostIds]),
          eq(run.workspaceId, input.workspaceId),
        ),
      )
  },

  /**
   * Makes a post that was just written in `tx` an AI series run waiting for a
   * person: `pending` until `slotAt`, the slot the run was written for. Only
   * the preparation of a run does this, in the transaction that creates the
   * post; every later move goes through `applyTransition`.
   */
  async markPending(
    input: { id: string; slotAt: Date; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(socialPostModel)
      .set({ approvalSlotAt: input.slotAt, approvalState: "pending" })
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
  },

  /**
   * Moves a post from one approval state to another, only if it is still in
   * `from`: one UPDATE conditional on the current state, so a decision that lost
   * a race writes nothing. ONLY `approval-transitions.ts` in the business package
   * may call this: it checks that the move exists and who may make it. `false`
   * when the post was no longer in `from`.
   */
  async applyTransition(
    input: {
      from: SocialPostApprovalState
      id: string
      to: SocialPostApprovalState
      workspaceId: string
    },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const rows = await tx
      .update(socialPostModel)
      .set({
        approvalState: input.to,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
          eq(socialPostModel.approvalState, input.from),
        ),
      )
      .returning({ id: socialPostModel.id })
    return rows.length > 0
  },
}

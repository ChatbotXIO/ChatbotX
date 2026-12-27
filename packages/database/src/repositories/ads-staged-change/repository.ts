import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  lt,
  or,
  sql,
} from "../../client"
import type { AdsChangeActorKind } from "../../partials/ads-change"
import type {
  AdsApprovalCategory,
  AdsStagedChangeState,
} from "../../partials/ads-staged-change"
import { adsStagedChangeModel } from "../../schema"
import type { AdsStagedChangeModel } from "../../types"
import { workspaceRepository } from "../workspace/repository"

export type StagedActor = { kind: AdsChangeActorKind; id: string }

export type StageInput = {
  workspaceId: string
  procedure: string
  category: AdsApprovalCategory
  network: string
  level: string
  payload: Record<string, unknown>
  previewBound: string | null
  fingerprint: string
  proposer: StagedActor & { personId: string | null }
  expiresAt: Date
}

const approvingBy = (input: {
  workspaceId: string
  id: string
  decider: StagedActor
  attempts: number
}) =>
  and(
    eq(adsStagedChangeModel.workspaceId, input.workspaceId),
    eq(adsStagedChangeModel.id, input.id),
    eq(adsStagedChangeModel.state, "approving"),
    eq(adsStagedChangeModel.deciderKind, input.decider.kind),
    eq(adsStagedChangeModel.deciderId, input.decider.id),
    // The attempt the closing process took: an older process can never close a newer attempt.
    eq(adsStagedChangeModel.attempts, input.attempts),
  )

const OPEN_STATES = ["pending", "approving"] as const

export const adsStagedChangeRepository = {
  /**
   * Stores a pending change, or answers the open one of the same payload (a
   * double click, a retried call). False `isNew` means the row is another
   * call's. `workspaceUnavailable`: the workspace is being purged.
   */
  async stage(
    input: StageInput,
    tx: DatabaseClient = db,
  ): Promise<
    | { kind: "workspaceUnavailable" }
    | { kind: "raced" }
    | { kind: "staged"; row: AdsStagedChangeModel; isNew: boolean }
  > {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { kind: "workspaceUnavailable" } as const
      }
      // An overdue twin the expiry job has not marked yet must not block a fresh staging.
      await client
        .update(adsStagedChangeModel)
        .set({ state: "expired", updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(
          and(
            eq(adsStagedChangeModel.workspaceId, input.workspaceId),
            eq(adsStagedChangeModel.fingerprint, input.fingerprint),
            eq(adsStagedChangeModel.state, "pending"),
            sql`${adsStagedChangeModel.expiresAt} <= CURRENT_TIMESTAMP`,
          ),
        )
      const [inserted] = await client
        .insert(adsStagedChangeModel)
        .values({
          workspaceId: input.workspaceId,
          procedure: input.procedure,
          category: input.category,
          network: input.network,
          level: input.level,
          payload: input.payload,
          previewBound: input.previewBound,
          fingerprint: input.fingerprint,
          proposerKind: input.proposer.kind,
          proposerId: input.proposer.id,
          proposerPersonId: input.proposer.personId,
          state: "pending",
          attempts: 0,
          expiresAt: input.expiresAt,
        })
        .onConflictDoNothing()
        .returning()
      if (inserted) {
        return { kind: "staged", row: inserted, isNew: true } as const
      }
      const [open] = await client
        .select()
        .from(adsStagedChangeModel)
        .where(
          and(
            eq(adsStagedChangeModel.workspaceId, input.workspaceId),
            eq(adsStagedChangeModel.fingerprint, input.fingerprint),
            inArray(adsStagedChangeModel.state, [...OPEN_STATES]),
          ),
        )
        .limit(1)
      // No open twin means it was decided between the insert and the read: the caller stages again.
      return open
        ? ({ kind: "staged", row: open, isNew: false } as const)
        : ({ kind: "raced" } as const)
    })
  },

  /** The change of this payload that is still open (`pending` and not overdue, or being approved), if any. */
  async findOpenByFingerprint(
    input: { workspaceId: string; fingerprint: string },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel | null> {
    const [row] = await tx
      .select()
      .from(adsStagedChangeModel)
      .where(
        and(
          eq(adsStagedChangeModel.workspaceId, input.workspaceId),
          eq(adsStagedChangeModel.fingerprint, input.fingerprint),
          or(
            eq(adsStagedChangeModel.state, "approving"),
            and(
              eq(adsStagedChangeModel.state, "pending"),
              sql`${adsStagedChangeModel.expiresAt} > CURRENT_TIMESTAMP`,
            ),
          ),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel | null> {
    const [row] = await tx
      .select()
      .from(adsStagedChangeModel)
      .where(
        and(
          eq(adsStagedChangeModel.workspaceId, input.workspaceId),
          eq(adsStagedChangeModel.id, input.id),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** One page, newest first, by keyset on the id (time-ordered, served by the (workspaceId, id) index). */
  async list(
    input: {
      workspaceId: string
      states?: readonly AdsStagedChangeState[]
      proposer?: StagedActor
      id?: string
      beforeId?: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel[]> {
    return await tx
      .select()
      .from(adsStagedChangeModel)
      .where(
        and(
          eq(adsStagedChangeModel.workspaceId, input.workspaceId),
          input.states
            ? inArray(adsStagedChangeModel.state, [...input.states])
            : undefined,
          input.proposer
            ? and(
                eq(adsStagedChangeModel.proposerKind, input.proposer.kind),
                eq(adsStagedChangeModel.proposerId, input.proposer.id),
              )
            : undefined,
          input.id ? eq(adsStagedChangeModel.id, input.id) : undefined,
          input.beforeId
            ? lt(adsStagedChangeModel.id, input.beforeId)
            : undefined,
        ),
      )
      .orderBy(desc(adsStagedChangeModel.id))
      .limit(input.limit)
  },

  /**
   * The one transition that lets a person act on a pending change. A single
   * statement: of two approvers (or an approver and a reject) at once exactly
   * one gets the row; an expired row is never taken, whether or not the expiry
   * job has run. Approving moves it to `approving` (its write follows).
   */
  async takeForDecision(
    input: {
      workspaceId: string
      id: string
      decision: "approving" | "rejected"
      decider: StagedActor
      now: Date
    },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel | null> {
    const [row] = await tx
      .update(adsStagedChangeModel)
      .set({
        state: input.decision,
        deciderKind: input.decider.kind,
        deciderId: input.decider.id,
        decidedAt: input.now,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(
          eq(adsStagedChangeModel.workspaceId, input.workspaceId),
          eq(adsStagedChangeModel.id, input.id),
          eq(adsStagedChangeModel.state, "pending"),
          sql`${adsStagedChangeModel.expiresAt} > ${input.now.toISOString()}::timestamptz`,
        ),
      )
      .returning()
    return row ?? null
  },

  /** Closes an `approving` change the decider's write answered for: `applied` or `failed`. Only the row's own decider and attempt, only while `approving`. */
  async finish(
    input: {
      workspaceId: string
      id: string
      decider: StagedActor
      attempts: number
      state: "applied" | "failed"
      resultRequestId: string | null
      resultCode: string | null
      result: Record<string, unknown> | null
    },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel | null> {
    const [row] = await tx
      .update(adsStagedChangeModel)
      .set({
        state: input.state,
        resultRequestId: input.resultRequestId,
        resultCode: input.resultCode,
        result: input.result,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(approvingBy(input))
      .returning()
    return row ?? null
  },

  /** An `approving` change whose write sent nothing and may be retried goes back to `pending` (one more attempt, no decider). */
  async release(
    input: {
      workspaceId: string
      id: string
      decider: StagedActor
      attempts: number
      resultCode: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel | null> {
    const [row] = await tx
      .update(adsStagedChangeModel)
      .set({
        state: "pending",
        attempts: sql`${adsStagedChangeModel.attempts} + 1`,
        deciderKind: null,
        deciderId: null,
        decidedAt: null,
        resultCode: input.resultCode,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(approvingBy(input))
      .returning()
    return row ?? null
  },

  /**
   * Marks pending changes past their time `expired`, one bounded batch
   * (`SKIP LOCKED`: concurrent runs take different rows). Returns how many.
   */
  async expireDue(
    input: { now: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const expired = await tx.execute<{ id: string }>(sql`
      UPDATE ${adsStagedChangeModel}
      SET "state" = 'expired', "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" IN (
        SELECT "id" FROM ${adsStagedChangeModel}
        WHERE "state" = 'pending' AND "expiresAt" <= ${input.now.toISOString()}::timestamptz
        ORDER BY "expiresAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    return expired.rows.length
  },

  /** Approvals left in `approving` since before `staleBefore` (the approver's process died between taking it and closing it). */
  async listStuckApproving(
    input: { staleBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdsStagedChangeModel[]> {
    return await tx
      .select()
      .from(adsStagedChangeModel)
      .where(
        and(
          eq(adsStagedChangeModel.state, "approving"),
          lt(adsStagedChangeModel.updatedAt, input.staleBefore),
        ),
      )
      .orderBy(adsStagedChangeModel.updatedAt)
      .limit(input.limit)
  },

  /** Deletes closed changes (applied, failed, rejected, expired) last touched before `before`, one bounded batch; open ones are never deleted. */
  async deleteClosedBefore(
    input: { before: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const deleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM ${adsStagedChangeModel}
      WHERE "id" IN (
        SELECT "id" FROM ${adsStagedChangeModel}
        WHERE "state" NOT IN ('pending', 'approving') AND "updatedAt" < ${input.before.toISOString()}::timestamptz
        ORDER BY "updatedAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    return deleted.rows.length
  },
}

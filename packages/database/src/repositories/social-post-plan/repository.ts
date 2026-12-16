import type { PostPlanSuggestion } from "@chatbotx.io/utils/post-plan"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  getTableColumns,
  inArray,
  lt,
  sql,
} from "../../client"
import {
  SOCIAL_POST_PLAN_DRAFTING_LEASE_MS,
  SOCIAL_POST_PLAN_ITEM_LEASE_MS,
  SOCIAL_POST_PLAN_RETRYABLE_ERROR_CODES,
} from "../../partials/social-post-plan"
import { socialPostPlanItemModel, socialPostPlanModel } from "../../schema"
import type { SocialPostPlanItemModel, SocialPostPlanModel } from "../../types"

export type SocialPostPlanRef = { id: string; workspaceId: string }
export type SocialPostPlanItemRef = {
  id: string
  planId: string
  workspaceId: string
}

export type CreateSocialPostPlanInput = {
  createdBy: string | null
  days: 7 | 30
  destinationIds: string[]
  items: readonly PostPlanSuggestion[]
  /** The posts' language (a BCP-47 code), or null for the page's. */
  language: string | null
  postsPerWeek: number
  timezone: string
  workspaceId: string
}

/**
 * Every lease is written and compared with the database's clock (`now()`), so
 * two app servers whose clocks differ never disagree about a lease. Functions,
 * not constants: nothing runs when the module loads.
 */
const leaseFromNow = () =>
  sql`now() + (${SOCIAL_POST_PLAN_DRAFTING_LEASE_MS} * interval '1 millisecond')`

/**
 * A `drafting` plan is stalled once its lease ran out AND one more lease
 * length passed (twice the lease in all), so a chain whose next step waits
 * behind a long job on the shared worker (a video render) is not taken for
 * dead. The one definition of "stalled": the flag the screens read, the
 * release when another plan starts, and the sweeper all use it.
 */
const stalledCondition = () =>
  sql`(${socialPostPlanModel.status} = 'drafting' AND ${socialPostPlanModel.draftingLeaseExpiresAt} + (${SOCIAL_POST_PLAN_DRAFTING_LEASE_MS} * interval '1 millisecond') < now())`

/** Whether the plan is stalled, as a column. */
const stalled = () => sql<boolean>`${stalledCondition()}`

/** The line statuses a seller may still change: nothing is writing them. */
const EDITABLE_ITEM_STATUSES = ["planned", "failed"] as const

const itemOf = (input: SocialPostPlanItemRef) =>
  and(
    eq(socialPostPlanItemModel.id, input.id),
    eq(socialPostPlanItemModel.planId, input.planId),
    eq(socialPostPlanItemModel.workspaceId, input.workspaceId),
  )

/**
 * Every write to a line is ONE conditional UPDATE on its `status`, so a seller
 * editing one line and a worker writing another never overwrite each other,
 * and an edit that loses to a worker's claim of the same line writes nothing
 * (returns `null`).
 */
export const socialPostPlanRepository = {
  /** The plan and all its lines in one transaction, so a plan never exists without them. */
  async create(
    input: CreateSocialPostPlanInput,
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanModel> {
    return await database.transaction(async (tx) => {
      const [plan] = await tx
        .insert(socialPostPlanModel)
        .values({
          createdBy: input.createdBy,
          days: input.days,
          destinationIds: input.destinationIds,
          language: input.language,
          postsPerWeek: input.postsPerWeek,
          status: "ready",
          timezone: input.timezone,
          workspaceId: input.workspaceId,
        })
        .returning()
      if (input.items.length > 0) {
        await tx.insert(socialPostPlanItemModel).values(
          input.items.map((item, position) => ({
            date: item.date,
            format: item.format,
            idea: item.idea,
            planId: plan.id,
            position,
            status: "planned" as const,
            time: item.time,
            workspaceId: input.workspaceId,
          })),
        )
      }
      return plan
    })
  },

  async findById(
    input: SocialPostPlanRef,
    database: DatabaseClient = db,
  ): Promise<(SocialPostPlanModel & { stalled: boolean }) | null> {
    const [row] = await database
      .select({
        ...getTableColumns(socialPostPlanModel),
        stalled: stalled(),
      })
      .from(socialPostPlanModel)
      .where(
        and(
          eq(socialPostPlanModel.id, input.id),
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** All the lines of a plan in plan order: one query, never one per line. */
  async listItems(
    input: { planId: string; workspaceId: string },
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel[]> {
    return await database
      .select()
      .from(socialPostPlanItemModel)
      .where(
        and(
          eq(socialPostPlanItemModel.planId, input.planId),
          eq(socialPostPlanItemModel.workspaceId, input.workspaceId),
        ),
      )
      .orderBy(asc(socialPostPlanItemModel.position))
  },

  async findItem(
    input: SocialPostPlanItemRef,
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .select()
      .from(socialPostPlanItemModel)
      .where(itemOf(input))
      .limit(1)
    return row ?? null
  },

  /** `null` when the line is not `planned` or `failed` (a worker holds it, it was drafted or skipped) or does not exist. */
  async skipItem(
    input: SocialPostPlanItemRef,
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .update(socialPostPlanItemModel)
      .set({ errorCode: null, status: "skipped" })
      .where(
        and(
          itemOf(input),
          inArray(socialPostPlanItemModel.status, EDITABLE_ITEM_STATUSES),
        ),
      )
      .returning()
    return row ?? null
  },

  /** Takes a skipped line back: `planned` again. `null` when it is not `skipped`. */
  async restoreItem(
    input: SocialPostPlanItemRef,
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .update(socialPostPlanItemModel)
      .set({ status: "planned" })
      .where(and(itemOf(input), eq(socialPostPlanItemModel.status, "skipped")))
      .returning()
    return row ?? null
  },

  /**
   * A new idea for the line; date, time and format stay. A failed line is
   * `planned` again. Written only while the line still holds `baseIdeaId` (the
   * idea the new one was made to replace), so an answer that arrives late
   * never overwrites a newer idea.
   */
  async replaceItemIdea(
    input: SocialPostPlanItemRef & {
      baseIdeaId: string
      idea: SocialPostPlanItemModel["idea"]
    },
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .update(socialPostPlanItemModel)
      .set({ errorCode: null, idea: input.idea, status: "planned" })
      .where(
        and(
          itemOf(input),
          inArray(socialPostPlanItemModel.status, EDITABLE_ITEM_STATUSES),
          sql`${socialPostPlanItemModel.idea}->>'id' = ${input.baseIdeaId}`,
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Starts drafting a `ready` plan, or a `done` one that has a line to write
   * again (a replaced failed line), only while it has one: a `planned` line, or
   * a `drafting` line whose claim ran out (its worker died, the next worker
   * takes it again).
   * One transaction: first a plan of this workspace whose drafting lease has
   * run out (its worker died) goes back to `ready`, so it never blocks the
   * workspace; then this plan takes `drafting` with a fresh lease. The partial
   * unique index `SocialPostPlan_workspaceId_drafting_key` makes a second
   * live plan of the workspace fail with a unique violation, so two calls at
   * once let exactly one through. `null` when the plan is not startable.
   */
  async startDrafting(
    input: SocialPostPlanRef,
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanModel | null> {
    return await database.transaction(async (tx) => {
      await tx
        .update(socialPostPlanModel)
        .set({ draftingLeaseExpiresAt: null, status: "ready" })
        .where(
          and(
            eq(socialPostPlanModel.workspaceId, input.workspaceId),
            stalledCondition(),
          ),
        )
      // Lines that failed for the system's sake are written again with the
      // plan, only when the plan is startable (not drafting, not another's).
      await tx
        .update(socialPostPlanItemModel)
        .set({ errorCode: null, status: "planned" })
        .where(
          and(
            eq(socialPostPlanItemModel.planId, input.id),
            eq(socialPostPlanItemModel.workspaceId, input.workspaceId),
            eq(socialPostPlanItemModel.status, "failed"),
            inArray(
              socialPostPlanItemModel.errorCode,
              SOCIAL_POST_PLAN_RETRYABLE_ERROR_CODES as string[],
            ),
            sql`EXISTS (
              SELECT 1 FROM ${socialPostPlanModel}
              WHERE ${socialPostPlanModel.id} = ${input.id}
                AND ${socialPostPlanModel.status} IN ('ready', 'done')
            )`,
          ),
        )
      const [row] = await tx
        .update(socialPostPlanModel)
        .set({
          draftingLeaseExpiresAt: leaseFromNow(),
          status: "drafting",
        })
        .where(
          and(
            eq(socialPostPlanModel.id, input.id),
            eq(socialPostPlanModel.workspaceId, input.workspaceId),
            inArray(socialPostPlanModel.status, ["ready", "done"]),
            sql`EXISTS (
              SELECT 1 FROM ${socialPostPlanItemModel}
              WHERE ${socialPostPlanItemModel.planId} = ${socialPostPlanModel.id}
                AND (
                  ${socialPostPlanItemModel.status} = 'planned'
                  OR (
                    ${socialPostPlanItemModel.status} = 'drafting'
                    AND ${socialPostPlanItemModel.leaseExpiresAt} < now()
                  )
                )
            )`,
          ),
        )
        .returning()
      return row ?? null
    })
  },

  /**
   * One page of the workspace's plans, newest first. Keyset on
   * `(createdAt, id)` (the `workspaceId_createdAt` index); `after` is the
   * `cursor` of the last row of the previous page, kept as the database's own
   * text so microseconds are never lost. Fetches one row more than `limit`
   * so the caller knows whether another page exists.
   */
  async list(
    input: {
      after?: { createdAt: string; id: string }
      limit: number
      workspaceId: string
    },
    database: DatabaseClient = db,
  ): Promise<(SocialPostPlanModel & { cursorAt: string; stalled: boolean })[]> {
    return await database
      .select({
        ...getTableColumns(socialPostPlanModel),
        cursorAt: sql<string>`${socialPostPlanModel.createdAt}::text`,
        stalled: stalled(),
      })
      .from(socialPostPlanModel)
      .where(
        and(
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
          input.after
            ? sql`(${socialPostPlanModel.createdAt}, ${socialPostPlanModel.id}) < (${input.after.createdAt}::timestamptz, ${input.after.id}::bigint)`
            : undefined,
        ),
      )
      .orderBy(
        desc(socialPostPlanModel.createdAt),
        desc(socialPostPlanModel.id),
      )
      .limit(input.limit + 1)
  },

  /**
   * The drafting worker's heartbeat: pushes the plan's lease out by
   * `SOCIAL_POST_PLAN_DRAFTING_LEASE_MS`. `false` when the plan is no longer
   * `drafting` (released as stalled, or finished): the worker stops.
   */
  async renewDraftingLease(
    input: SocialPostPlanRef,
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanModel)
      .set({
        draftingLeaseExpiresAt: leaseFromNow(),
      })
      .where(
        and(
          eq(socialPostPlanModel.id, input.id),
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
          eq(socialPostPlanModel.status, "drafting"),
        ),
      )
      .returning({ id: socialPostPlanModel.id })
    return rows.length > 0
  },

  /**
   * Ends the drafting: `drafting` to `done` (lease cleared), only when no line
   * is `planned` and none is `drafting` with a live claim. A line that is
   * `skipped`, `drafted` or `failed` never blocks, so a plan whose lines were
   * all skipped finishes too. `false` when the plan is not `drafting` or
   * still has work.
   */
  async finishDrafting(
    input: SocialPostPlanRef,
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanModel)
      .set({ draftingLeaseExpiresAt: null, status: "done" })
      .where(
        and(
          eq(socialPostPlanModel.id, input.id),
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
          eq(socialPostPlanModel.status, "drafting"),
          sql`NOT EXISTS (
            SELECT 1 FROM ${socialPostPlanItemModel}
            WHERE ${socialPostPlanItemModel.planId} = ${socialPostPlanModel.id}
              AND (
                ${socialPostPlanItemModel.status} = 'planned'
                OR (
                  ${socialPostPlanItemModel.status} = 'drafting'
                  AND ${socialPostPlanItemModel.leaseExpiresAt} >= now()
                )
              )
          )`,
        ),
      )
      .returning({ id: socialPostPlanModel.id })
    return rows.length > 0
  },

  /** A claimed line goes back to `planned` (the worker will not write it now), only for the claim's holder. `false` when the claim was lost. */
  async releaseItem(
    input: SocialPostPlanItemRef & { attempt: number },
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanItemModel)
      .set({ leaseExpiresAt: null, status: "planned" })
      .where(
        and(
          itemOf(input),
          eq(socialPostPlanItemModel.attempt, input.attempt),
          eq(socialPostPlanItemModel.status, "drafting"),
        ),
      )
      .returning({ id: socialPostPlanItemModel.id })
    return rows.length > 0
  },

  /**
   * A stalled plan with nothing left to write ends (`done`): no line is
   * `planned` and none is `drafting` (a `drafting` line of a dead worker still
   * has to be written, so the plan is started again instead). `false` when the
   * plan is not stalled or still has work.
   */
  async finishStalled(
    input: SocialPostPlanRef,
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanModel)
      .set({ draftingLeaseExpiresAt: null, status: "done" })
      .where(
        and(
          eq(socialPostPlanModel.id, input.id),
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
          stalledCondition(),
          sql`NOT EXISTS (
            SELECT 1 FROM ${socialPostPlanItemModel}
            WHERE ${socialPostPlanItemModel.planId} = ${socialPostPlanModel.id}
              AND ${socialPostPlanItemModel.status} IN ('planned', 'drafting')
          )`,
        ),
      )
      .returning({ id: socialPostPlanModel.id })
    return rows.length > 0
  },

  /**
   * Stalled plans (their worker is gone), oldest lease first, at most `limit`.
   * A workspace has at most one `drafting` plan (the partial unique index), so
   * one workspace can never fill the batch with several plans.
   */
  async findStalled(
    input: { limit: number },
    database: DatabaseClient = db,
  ): Promise<Pick<SocialPostPlanModel, "createdBy" | "id" | "workspaceId">[]> {
    return await database
      .select({
        createdBy: socialPostPlanModel.createdBy,
        id: socialPostPlanModel.id,
        workspaceId: socialPostPlanModel.workspaceId,
      })
      .from(socialPostPlanModel)
      .where(stalledCondition())
      .orderBy(asc(socialPostPlanModel.draftingLeaseExpiresAt))
      .limit(input.limit)
  },

  /**
   * Puts a `drafting` plan back to `ready` (its job could not be queued, or the
   * day's limit stopped it), clearing the lease. With `onlyIfStalled` (the
   * sweeper) it releases the plan only while it is still stalled: a chain that
   * came back to life and renewed the lease between the sweeper's read and this
   * write is left alone. `false` when nothing was released.
   */
  async releaseDrafting(
    input: SocialPostPlanRef & { onlyIfStalled?: boolean },
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanModel)
      .set({ draftingLeaseExpiresAt: null, status: "ready" })
      .where(
        and(
          eq(socialPostPlanModel.id, input.id),
          eq(socialPostPlanModel.workspaceId, input.workspaceId),
          eq(socialPostPlanModel.status, "drafting"),
          input.onlyIfStalled ? stalledCondition() : undefined,
        ),
      )
      .returning({ id: socialPostPlanModel.id })
    return rows.length > 0
  },

  /**
   * Takes the next line to write, in plan order: `planned`, or `drafting` whose
   * claim ran out (its worker died). One UPDATE that increments `attempt` (the
   * fence the claim's holder must still match to write the line) and sets the
   * line's lease. `FOR UPDATE SKIP LOCKED` lets two workers claim two
   * different lines and never the same one. `null` when nothing is left.
   */
  async claimNextItem(
    input: { planId: string; workspaceId: string },
    database: DatabaseClient = db,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .update(socialPostPlanItemModel)
      .set({
        attempt: sql`${socialPostPlanItemModel.attempt} + 1`,
        errorCode: null,
        leaseExpiresAt: sql`now() + (${SOCIAL_POST_PLAN_ITEM_LEASE_MS} * interval '1 millisecond')`,
        status: "drafting",
      })
      .where(
        sql`${socialPostPlanItemModel.id} = (
          SELECT candidate."id" FROM ${socialPostPlanItemModel} AS candidate
          WHERE candidate."planId" = ${input.planId}
            AND candidate."workspaceId" = ${input.workspaceId}
            AND (
              candidate."status" = 'planned'
              OR (candidate."status" = 'drafting' AND candidate."leaseExpiresAt" < now())
            )
          ORDER BY candidate."position"
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )`,
      )
      .returning()
    return row ?? null
  },

  /**
   * Locks the line for the claim's holder: the row only while it is still
   * `drafting` and `attempt` is the holder's own. `null` when the claim was
   * lost (another worker took the line, it was skipped or changed): the
   * caller's transaction then writes nothing. The lock holds until the
   * transaction ends, so a second claim of the line waits for it.
   */
  async lockClaim(
    input: SocialPostPlanItemRef & { attempt: number },
    database: DatabaseClient,
  ): Promise<SocialPostPlanItemModel | null> {
    const [row] = await database
      .select()
      .from(socialPostPlanItemModel)
      .where(
        and(
          itemOf(input),
          eq(socialPostPlanItemModel.attempt, input.attempt),
          eq(socialPostPlanItemModel.status, "drafting"),
        ),
      )
      .for("update")
      .limit(1)
    return row ?? null
  },

  /** The draft exists: `drafted` with its post id, only for the claim's holder (`attempt`). `false` when the claim was lost. */
  async markDrafted(
    input: SocialPostPlanItemRef & { attempt: number; socialPostId: string },
    database: DatabaseClient,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanItemModel)
      .set({
        errorCode: null,
        leaseExpiresAt: null,
        socialPostId: input.socialPostId,
        status: "drafted",
      })
      .where(
        and(
          itemOf(input),
          eq(socialPostPlanItemModel.attempt, input.attempt),
          eq(socialPostPlanItemModel.status, "drafting"),
        ),
      )
      .returning({ id: socialPostPlanItemModel.id })
    return rows.length > 0
  },

  /** The draft could not be written: `failed` with a code, only for the claim's holder (`attempt`). `false` when the claim was lost. */
  async markFailed(
    input: SocialPostPlanItemRef & { attempt: number; errorCode: string },
    database: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await database
      .update(socialPostPlanItemModel)
      .set({
        errorCode: input.errorCode,
        leaseExpiresAt: null,
        status: "failed",
      })
      .where(
        and(
          itemOf(input),
          eq(socialPostPlanItemModel.attempt, input.attempt),
          eq(socialPostPlanItemModel.status, "drafting"),
        ),
      )
      .returning({ id: socialPostPlanItemModel.id })
    return rows.length > 0
  },

  /** Lines a worker claimed and never settled (`drafting`, claim ran out) become `failed`. Returns how many. */
  async failAbandonedItems(
    input: { errorCode: string; planId: string; workspaceId: string },
    database: DatabaseClient = db,
  ): Promise<number> {
    const rows = await database
      .update(socialPostPlanItemModel)
      .set({
        errorCode: input.errorCode,
        leaseExpiresAt: null,
        status: "failed",
      })
      .where(
        and(
          eq(socialPostPlanItemModel.planId, input.planId),
          eq(socialPostPlanItemModel.workspaceId, input.workspaceId),
          eq(socialPostPlanItemModel.status, "drafting"),
          lt(socialPostPlanItemModel.leaseExpiresAt, sql`now()`),
        ),
      )
      .returning({ id: socialPostPlanItemModel.id })
    return rows.length
  },
}

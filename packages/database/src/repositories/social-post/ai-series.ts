import {
  AI_SERIES_PREPARE_LEAD_HOURS,
  type AiSeriesSchedule,
} from "@chatbotx.io/utils/ai-series-schedule"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import { and, desc, eq, exists, inArray, lt, sql } from "drizzle-orm"
import { type DatabaseClient, db } from "../../client"
import {
  aiMediaJobModel,
  socialPostMediaModel,
  socialPostModel,
  socialPostRecurrenceModel,
  socialPostRecurrenceOccurrenceModel,
  socialPostTargetMediaModel,
  socialPostTargetModel,
} from "../../schema"
import type { SocialPostRecurrenceModel } from "../../types"

const r = socialPostRecurrenceModel

/**
 * An AI series row that a worker claimed for preparation: the run at
 * `nextRunAt`. `aiPrepareAttempts` is the attempt this claim will be when its
 * job starts (the stored count plus one): the claim itself counts nothing.
 */
export type ClaimedAiSeriesRun = Pick<
  SocialPostRecurrenceModel,
  | "aiPrepareAttempts"
  | "aiPrepareFence"
  | "aiSchedule"
  | "id"
  | "nextRunAt"
  | "rule"
  | "workspaceId"
> & {
  /** The lease this claim set, as the database writes it (microseconds): hand it back to `releaseClaim`. */
  leaseToken: string
}

/**
 * The post is the template of an AI series (it only holds the destinations; the
 * series' own operations are the only way to change it). The one definition:
 * the post list, its counts and the calendar, and the refusals to edit, delete,
 * duplicate or publish it, all read this. `SocialPostRecurrence_socialPostId_key`
 * serves the lookup.
 */
export const aiSeriesTemplateExists = () =>
  exists(
    db
      .select({ one: sql`1` })
      .from(r)
      .where(and(eq(r.socialPostId, socialPostModel.id), eq(r.mode, "ai"))),
  )

/** A series is "live" until it ends: a paused one still counts against the cap. */
const liveAiSeries = (workspaceId: string) =>
  and(
    eq(r.workspaceId, workspaceId),
    eq(r.mode, "ai"),
    sql`${r.endedAt} IS NULL`,
  )

export const socialPostAiSeriesRepository = {
  /**
   * Serialises the creators of one workspace's AI series, so the cap on live
   * series cannot be passed by two creates that both counted below it. Held
   * until the transaction ends.
   */
  async lockWorkspaceSeries(
    workspaceId: string,
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ai-series:${workspaceId}`}, 0))`,
    )
  },

  /**
   * Gives up a claim: clears the lease so the next scan may claim the run at
   * once. It matches the lease the claim itself holds (`leaseToken`), not the
   * fence: an edit adds to the fence but leaves the lease in place, so a worker
   * that finds its fence stale can still release the lease it holds, while a
   * claim taken after this one holds a different lease and is left alone.
   * - `holdMs`: keep the lease for this long instead of clearing it (a frozen
   *   workspace is looked at again after the wait, not on every scan).
   * - `refundAttempt`: give back the attempt the job counted when it started,
   *   for a try that paid for nothing (the rate limit never let it through).
   * `false` when the lease is no longer this claim's (settled, or taken again).
   */
  async releaseClaim(
    input: {
      holdMs?: number
      id: string
      leaseToken: string
      refundAttempt?: boolean
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(r)
      .set({
        ...(input.refundAttempt
          ? { aiPrepareAttempts: sql`GREATEST(${r.aiPrepareAttempts} - 1, 0)` }
          : {}),
        aiPrepareLeaseExpiresAt:
          input.holdMs === undefined
            ? null
            : sql`now() + (${input.holdMs} * interval '1 millisecond')`,
      })
      .where(
        and(
          eq(r.id, input.id),
          eq(r.workspaceId, input.workspaceId),
          eq(r.mode, "ai"),
          sql`${r.aiPrepareLeaseExpiresAt} = ${input.leaseToken}::timestamptz`,
        ),
      )
      .returning({ id: r.id })
    return rows.length > 0
  },

  /**
   * The job of a claim starts (or goes on): extends the lease and, with
   * `countAttempt`, counts the attempt. One UPDATE conditional on the claim
   * being the series' latest (`fence`) and still holding its lease
   * (`leaseToken`, expired or not: nobody else claimed it, or the fence would
   * differ). `null` when the claim was superseded (a later claim, an edit, a
   * pause, an end): the job must not call the AI. Returns the new lease token
   * and the attempt this claim now is.
   */
  async renewClaim(
    input: {
      countAttempt: boolean
      fence: number
      id: string
      leaseMs: number
      leaseToken: string
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<{ attempt: number; leaseToken: string } | null> {
    const [row] = await tx
      .update(r)
      .set({
        ...(input.countAttempt
          ? { aiPrepareAttempts: sql`${r.aiPrepareAttempts} + 1` }
          : {}),
        aiPrepareLeaseExpiresAt: sql`now() + (${input.leaseMs} * interval '1 millisecond')`,
      })
      .where(
        and(
          eq(r.id, input.id),
          eq(r.workspaceId, input.workspaceId),
          eq(r.mode, "ai"),
          eq(r.aiPrepareFence, input.fence),
          sql`${r.endedAt} IS NULL AND ${r.pausedAt} IS NULL`,
          sql`${r.aiPrepareLeaseExpiresAt} = ${input.leaseToken}::timestamptz`,
        ),
      )
      .returning({
        attempt: r.aiPrepareAttempts,
        leaseToken: sql<string>`${r.aiPrepareLeaseExpiresAt}::text`,
      })
    return row ?? null
  },

  /** Whether the run at `occurrenceAt` already has a ledger row. */
  async hasLedgerRow(
    input: { occurrenceAt: Date; recurrenceId: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ one: sql`1` })
      .from(socialPostRecurrenceOccurrenceModel)
      .where(
        and(
          eq(
            socialPostRecurrenceOccurrenceModel.recurrenceId,
            input.recurrenceId,
          ),
          eq(
            socialPostRecurrenceOccurrenceModel.occurrenceAt,
            input.occurrenceAt,
          ),
        ),
      )
      .limit(1)
    return row !== undefined
  },

  /**
   * Of these posts, the ones that have no picture or video (shared or of a
   * destination) and no image job that is still queued or running for them: a
   * seller has to choose a picture. Derived at read time, so it holds whatever
   * ended the job (a limit, a failure, a cancel, a lost worker).
   */
  async postsNeedingMedia(
    input: { socialPostIds: readonly string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<Set<string>> {
    if (input.socialPostIds.length === 0) {
      return new Set()
    }
    const ids = [...input.socialPostIds]
    const [shared, own, jobs] = await Promise.all([
      tx
        .selectDistinct({ id: socialPostMediaModel.socialPostId })
        .from(socialPostMediaModel)
        .where(
          and(
            eq(socialPostMediaModel.workspaceId, input.workspaceId),
            inArray(socialPostMediaModel.socialPostId, ids),
          ),
        ),
      tx
        .selectDistinct({ id: socialPostTargetModel.socialPostId })
        .from(socialPostTargetMediaModel)
        .innerJoin(
          socialPostTargetModel,
          eq(
            socialPostTargetModel.id,
            socialPostTargetMediaModel.socialPostTargetId,
          ),
        )
        .where(
          and(
            eq(socialPostTargetMediaModel.workspaceId, input.workspaceId),
            inArray(socialPostTargetModel.socialPostId, ids),
          ),
        ),
      tx
        .select({
          id: sql<string>`${aiMediaJobModel.input}->>'attachToSocialPostId'`,
        })
        .from(aiMediaJobModel)
        .where(
          and(
            eq(aiMediaJobModel.workspaceId, input.workspaceId),
            inArray(aiMediaJobModel.status, ["queued", "running"]),
            inArray(
              sql`${aiMediaJobModel.input}->>'attachToSocialPostId'`,
              ids,
            ),
          ),
        ),
    ])
    const covered = new Set([
      ...shared.map((row) => row.id),
      ...own.map((row) => row.id),
      ...jobs.map((row) => row.id),
    ])
    return new Set(ids.filter((id) => !covered.has(id)))
  },

  /** Whether the post is the template of an AI series. */
  async isTemplate(
    input: { socialPostId: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ one: sql`1` })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.socialPostId),
          eq(socialPostModel.workspaceId, input.workspaceId),
          aiSeriesTemplateExists(),
        ),
      )
      .limit(1)
    return row !== undefined
  },

  async countLive(workspaceId: string, tx: DatabaseClient): Promise<number> {
    return await tx.$count(r, liveAiSeries(workspaceId))
  },

  async insert(
    input: {
      accountedThroughAt: Date
      aiSchedule: AiSeriesSchedule
      aiTopic: string
      language: string | null
      nextRunAt: Date
      rule: RecurrenceRule
      socialPostId: string
      workspaceId: string
    },
    tx: DatabaseClient,
  ): Promise<SocialPostRecurrenceModel> {
    const [row] = await tx
      .insert(r)
      .values({
        ...input,
        mode: "ai",
      })
      .returning()
    if (!row) {
      throw new Error("The AI series was not stored")
    }
    return row
  },

  /**
   * An AI series by id. A copy series (or another workspace's) is `null`. With
   * `lock` the row is locked, which is taken AFTER the template post row, like
   * the copy series'.
   */
  async findById(
    input: { id: string; lock?: boolean; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<SocialPostRecurrenceModel | null> {
    const query = tx
      .select()
      .from(r)
      .where(
        and(
          eq(r.id, input.id),
          eq(r.workspaceId, input.workspaceId),
          eq(r.mode, "ai"),
        ),
      )
      .limit(1)
    const [row] = await (input.lock ? query.for("update") : query)
    return row ?? null
  },

  /** The workspace's AI series, newest first, keyset on `id` (`cursor` is the last id of the page before). Copy series never appear. */
  async listByWorkspace(
    input: { cursor?: string | null; limit: number; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<SocialPostRecurrenceModel[]> {
    return await tx
      .select()
      .from(r)
      .where(
        and(
          eq(r.workspaceId, input.workspaceId),
          eq(r.mode, "ai"),
          input.cursor ? lt(r.id, input.cursor) : undefined,
        ),
      )
      .orderBy(desc(r.id))
      .limit(input.limit)
  },

  /**
   * Takes the runs whose preparation time has come: a running AI series whose
   * slot is within its lead time (the database clock decides), with no live
   * claim. One UPDATE that sets the lease and adds one to
   * `aiPrepareFence` (the number the holder must still match to renew and
   * settle); `FOR UPDATE SKIP LOCKED` lets two workers take two different
   * series and never the same one. The claim does NOT count an attempt: the
   * job counts it when it starts (`renewClaim`), so a claim that waits in a
   * queue and expires burns nothing. A claim whose lease ran out is taken
   * again. Oldest slot first.
   */
  async claimDue(
    input: { leaseMs: number; limit: number },
    tx: DatabaseClient,
  ): Promise<ClaimedAiSeriesRun[]> {
    return await tx
      .update(r)
      .set({
        aiPrepareFence: sql`${r.aiPrepareFence} + 1`,
        aiPrepareLeaseExpiresAt: sql`now() + (${input.leaseMs} * interval '1 millisecond')`,
      })
      .where(
        sql`${r.id} IN (
          SELECT candidate."id" FROM ${r} AS candidate
          WHERE candidate."mode" = 'ai'
            AND candidate."endedAt" IS NULL
            AND candidate."pausedAt" IS NULL
            AND candidate."nextRunAt" IS NOT NULL
            AND candidate."nextRunAt" <= now() + (${AI_SERIES_PREPARE_LEAD_HOURS} * interval '1 hour')
            AND (candidate."aiPrepareLeaseExpiresAt" IS NULL OR candidate."aiPrepareLeaseExpiresAt" < now())
          ORDER BY candidate."nextRunAt", candidate."id"
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )`,
      )
      .returning({
        aiPrepareAttempts: sql<number>`${r.aiPrepareAttempts} + 1`,
        aiPrepareFence: r.aiPrepareFence,
        aiSchedule: r.aiSchedule,
        id: r.id,
        leaseToken: sql<string>`${r.aiPrepareLeaseExpiresAt}::text`,
        nextRunAt: r.nextRunAt,
        rule: r.rule,
        workspaceId: r.workspaceId,
      })
  },
}

import type { SQL } from "drizzle-orm"
import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  or,
  sql,
} from "../../client"
import {
  AI_MEDIA_JOB_LEASE_MS,
  AI_MEDIA_JOB_QUEUED_GRACE_MS,
  AI_MEDIA_JOB_REPLAY_WINDOW_MS,
  AI_MEDIA_JOB_RESULT_UNKNOWN,
  type AiMediaJobKind,
  type AiMediaJobProgress,
  isAiMediaJobAbandoned,
} from "../../partials/ai-media-job"
import { aiMediaJobModel } from "../../schema"
import type { AiMediaJobModel } from "../../types"

export type AiMediaJobRef = { id: string; workspaceId: string }

/** The claim a worker holds: it may write only while `attempt` is the stored one. */
type AiMediaJobFence = { id: string; attempt: number }

/** A row the sweeper read as overdue; the writes below act only while it still is. */
export type StaleAiMediaJob = Pick<
  AiMediaJobModel,
  | "attempt"
  | "id"
  | "input"
  | "kind"
  | "progress"
  | "providerTaskId"
  | "resultFileIds"
  | "status"
  | "workspaceId"
  | "leaseExpiresAt"
  | "queuedAt"
>

export type CreateAiMediaJobInput = {
  workspaceId: string
  createdBy: string | null
  origin: string
  kind: AiMediaJobKind
  input: Record<string, unknown>
  /** How many scenes, slides or images the job will produce. */
  total: number
  idempotencyKey?: string
}

export type CreateLimitedAiMediaJobInput = CreateAiMediaJobInput & {
  /** At most this many jobs of the same kind queued or running at once. */
  maxActive: number
  /**
   * What the caller's call is called (the service hashes caller, procedure and
   * key or request): the same value with the same `input` returns the job
   * already made (a derived key within `AI_MEDIA_JOB_REPLAY_WINDOW_MS`).
   */
  idempotencyKey: string
  /**
   * The caller chose the key: the job it names is returned whatever its
   * status (failed and canceled too) and however old, so an automatic send of
   * the same call can never start a second paid job. Without it only a job that is still
   * alive or finished is replayed, and a retry after a failure makes a new one.
   */
  replayAnyStatus?: boolean
  /**
   * At most `max` jobs of this kind created since `since` (a job that failed
   * before the provider took it, with no `providerTaskId`, does not count), counted in the same
   * locked transaction as the insert, so two simultaneous requests at `max - 1`
   * let only one through. The caller picks `since` (the start of the
   * workspace's day).
   */
  dailyLimit?: { max: number; since: Date }
  /**
   * Only answer a repeat: when the key names no job any more (it failed or
   * expired since the caller looked), nothing is created and the answer is
   * `notReplayed`, so a caller that skipped its own checks for a repeat makes
   * them before it creates.
   */
  replayOnly?: boolean
}

export type CreateLimitedAiMediaJobResult =
  | { outcome: "created" | "replayed"; job: AiMediaJobModel }
  | { outcome: "dailyLimitReached" | "limitReached" | "keyReused" }
  | { outcome: "notReplayed" }

const lockKey = (workspaceId: string) => `ai-media-job:${workspaceId}`

/**
 * The jobs a repeated key names, newest first, each with whether its request
 * is the new one (`sameRequest`). Served by the `(workspaceId, idempotencyKey)`
 * index, never a scan of the history. A derived key looks back only over the
 * replay window, and a canceled, failed or abandoned job is not replayed (a
 * retry after it starts a new job) and does not make the key "reused". A key
 * the caller chose (`replayAnyStatus`) names its job for as long as the row
 * exists, whatever its status or age, so a repeated send never pays twice (it
 * names one job: once a row has it, every later call is answered by that row).
 */
const jobsOfKey = async (
  database: DatabaseClient,
  input: {
    idempotencyKey: string
    replayAnyStatus?: boolean
    workspaceId: string
  },
  sameRequest: SQL<boolean>,
) => {
  const rows = await database
    .select({ job: aiMediaJobModel, sameRequest })
    .from(aiMediaJobModel)
    .where(
      and(
        eq(aiMediaJobModel.workspaceId, input.workspaceId),
        eq(aiMediaJobModel.idempotencyKey, input.idempotencyKey),
        ...(input.replayAnyStatus
          ? []
          : [
              inArray(aiMediaJobModel.status, ["queued", "running", "ready"]),
              gt(
                aiMediaJobModel.createdAt,
                new Date(Date.now() - AI_MEDIA_JOB_REPLAY_WINDOW_MS),
              ),
            ]),
      ),
    )
    .orderBy(desc(aiMediaJobModel.createdAt))
  const now = new Date()
  return input.replayAnyStatus
    ? rows
    : rows.filter((entry) => !isAiMediaJobAbandoned(entry.job, now))
}

/**
 * Every write after `create` is ONE conditional UPDATE and returns whether it
 * wrote: a `canceled` job is never overwritten, and a worker that is no longer
 * the latest claim writes nothing.
 */
export const aiMediaJobRepository = {
  async create(
    input: CreateAiMediaJobInput,
    tx: DatabaseClient = db,
  ): Promise<AiMediaJobModel> {
    const [row] = await tx
      .insert(aiMediaJobModel)
      .values({
        workspaceId: input.workspaceId,
        createdBy: input.createdBy,
        origin: input.origin,
        kind: input.kind,
        status: "queued",
        progress: { done: 0, total: input.total },
        input: input.input,
        idempotencyKey: input.idempotencyKey ?? null,
        // The time by which a worker must have claimed it (see the schema).
        leaseExpiresAt: new Date(Date.now() + AI_MEDIA_JOB_QUEUED_GRACE_MS),
      })
      .returning()
    return row
  },

  /**
   * The job a repeated `idempotencyKey` would return (the same read
   * `createWithinLimit` makes before it counts), or `null`. For a caller that
   * must know before it does paid or slow work whether the call is a repeat.
   */
  async findReplayable(
    input: {
      idempotencyKey: string
      replayAnyStatus?: boolean
      workspaceId: string
    },
    database: DatabaseClient = db,
  ): Promise<AiMediaJobModel | null> {
    const [earlier] = await jobsOfKey(database, input, sql<boolean>`true`)
    return earlier?.job ?? null
  },

  /**
   * `create` behind the workspace's limit, in ONE transaction that holds a
   * per-workspace advisory lock (the way `social-post/scheduling.ts` locks a
   * destination), so two simultaneous requests are counted one after the
   * other and never both pass. Jobs nobody is going to finish
   * (`isAiMediaJobAbandoned`) do not count, so a missing worker never jams the
   * limit. A repeated `idempotencyKey` is answered before the limit applies.
   */
  async createWithinLimit(
    input: CreateLimitedAiMediaJobInput,
    database: DatabaseClient = db,
  ): Promise<CreateLimitedAiMediaJobResult> {
    const {
      dailyLimit,
      idempotencyKey,
      maxActive,
      replayAnyStatus,
      replayOnly,
      ...row
    } = input
    return await database.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(row.workspaceId)}, 0))`,
      )
      // A request is the same request by what the caller asked (`askedHash`),
      // not by what the server added to the stored input (library ids made
      // from urls, saved defaults, the speech fixed at creation).
      const askedHash = (row.input as { askedHash?: unknown }).askedHash
      const [earlier] = await jobsOfKey(
        tx,
        { idempotencyKey, replayAnyStatus, workspaceId: row.workspaceId },
        typeof askedHash === "string"
          ? sql<boolean>`${aiMediaJobModel.input}->>'askedHash' = ${askedHash}`
          : sql<boolean>`${aiMediaJobModel.input} = ${JSON.stringify(row.input)}::jsonb`,
      )
      if (earlier) {
        return earlier.sameRequest
          ? { outcome: "replayed", job: earlier.job }
          : { outcome: "keyReused" }
      }
      if (replayOnly) {
        return { outcome: "notReplayed" }
      }
      const now = new Date()
      const active = await tx
        .select({
          status: aiMediaJobModel.status,
          leaseExpiresAt: aiMediaJobModel.leaseExpiresAt,
          queuedAt: aiMediaJobModel.queuedAt,
        })
        .from(aiMediaJobModel)
        .where(
          and(
            eq(aiMediaJobModel.workspaceId, row.workspaceId),
            eq(aiMediaJobModel.kind, row.kind),
            inArray(aiMediaJobModel.status, ["queued", "running"]),
          ),
        )
      if (
        active.filter((job) => !isAiMediaJobAbandoned(job, now)).length >=
        maxActive
      ) {
        return { outcome: "limitReached" }
      }
      if (dailyLimit) {
        const [today] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(aiMediaJobModel)
          .where(
            and(
              eq(aiMediaJobModel.workspaceId, row.workspaceId),
              eq(aiMediaJobModel.kind, row.kind),
              gte(aiMediaJobModel.createdAt, dailyLimit.since),
              // A job that failed before the provider ever took it (no task
              // id: a refused submit) made nothing, so it uses up no slot.
              // `resultUnknown` has no task id either, but the provider may
              // have taken (and charged) it, so it still counts.
              or(
                ne(aiMediaJobModel.status, "failed"),
                isNotNull(aiMediaJobModel.providerTaskId),
                eq(aiMediaJobModel.errorCode, AI_MEDIA_JOB_RESULT_UNKNOWN),
              ),
            ),
          )
        if ((today?.count ?? 0) >= dailyLimit.max) {
          return { outcome: "dailyLimitReached" }
        }
      }
      const job = await aiMediaJobRepository.create(
        { ...row, idempotencyKey },
        tx,
      )
      return { outcome: "created", job }
    })
  },

  async findById(
    input: AiMediaJobRef,
    tx: DatabaseClient = db,
  ): Promise<AiMediaJobModel | null> {
    const [row] = await tx
      .select()
      .from(aiMediaJobModel)
      .where(
        and(
          eq(aiMediaJobModel.id, input.id),
          eq(aiMediaJobModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Takes a `queued` job: `running`, a lease, and `attempt` one higher (the
   * fence). `null` when it is not queued (claimed by another worker, canceled,
   * finished) or belongs to another workspace.
   */
  async claim(
    input: AiMediaJobRef,
    tx: DatabaseClient = db,
  ): Promise<{ attempt: number } | null> {
    const [row] = await tx
      .update(aiMediaJobModel)
      .set({
        status: "running",
        attempt: sql`${aiMediaJobModel.attempt} + 1`,
        leaseExpiresAt: new Date(Date.now() + AI_MEDIA_JOB_LEASE_MS),
      })
      .where(
        and(
          eq(aiMediaJobModel.id, input.id),
          eq(aiMediaJobModel.workspaceId, input.workspaceId),
          eq(aiMediaJobModel.status, "queued"),
        ),
      )
      .returning({ attempt: aiMediaJobModel.attempt })
    return row ?? null
  },

  /**
   * Renews the lease to `until` (default: one lease from now). A renewal never
   * shortens a lease: an AI video's worker sets it past the wait before its
   * next poll, and a heartbeat that fires afterwards must not undo that.
   */
  async renewLease(
    input: AiMediaJobFence & { until?: Date },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const until = input.until ?? new Date(Date.now() + AI_MEDIA_JOB_LEASE_MS)
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        leaseExpiresAt: sql`GREATEST(${aiMediaJobModel.leaseExpiresAt}, ${until})`,
      })
      .where(runningClaim(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },

  /**
   * Reports progress and renews the lease. `resultFileIds` (the whole list so
   * far) and `providerTaskId` are written only when given: a rerun skips what
   * already has a file, and never submits paid work that has a task id.
   */
  async setProgress(
    input: AiMediaJobFence & {
      progress: AiMediaJobProgress
      resultFileIds?: string[]
      providerTaskId?: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        progress: input.progress,
        leaseExpiresAt: new Date(Date.now() + AI_MEDIA_JOB_LEASE_MS),
        ...(input.resultFileIds ? { resultFileIds: input.resultFileIds } : {}),
        ...(input.providerTaskId
          ? { providerTaskId: input.providerTaskId }
          : {}),
      })
      .where(runningClaim(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },

  /** `false` when the job was canceled or claimed again meanwhile: the caller deletes what it made. */
  async finish(
    input: AiMediaJobFence & { resultFileIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        status: "ready",
        resultFileIds: input.resultFileIds,
        leaseExpiresAt: null,
        errorCode: null,
      })
      .where(runningClaim(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },

  async fail(
    input: AiMediaJobFence & { errorCode: string; errorDetail?: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        status: "failed",
        errorCode: input.errorCode,
        leaseExpiresAt: null,
        ...(input.errorDetail
          ? {
              progress: sql`${aiMediaJobModel.progress} || ${JSON.stringify({ errorDetail: input.errorDetail })}::jsonb`,
            }
          : {}),
      })
      .where(runningClaim(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },

  /**
   * Cancels a `queued` or `running` job. Racing `finish`: exactly one wins, and
   * this returns the row as it ended up (`canceled: false` with the `ready` row
   * when the finish won). `null` when the job does not exist in the workspace.
   */
  async cancel(
    input: AiMediaJobRef,
    tx: DatabaseClient = db,
  ): Promise<{ canceled: boolean; job: AiMediaJobModel } | null> {
    const [canceled] = await tx
      .update(aiMediaJobModel)
      .set({ status: "canceled", leaseExpiresAt: null })
      .where(
        and(
          eq(aiMediaJobModel.id, input.id),
          eq(aiMediaJobModel.workspaceId, input.workspaceId),
          inArray(aiMediaJobModel.status, ["queued", "running"]),
        ),
      )
      .returning()
    if (canceled) {
      return { canceled: true, job: canceled }
    }
    const job = await aiMediaJobRepository.findById(input, tx)
    return job ? { canceled: false, job } : null
  },

  /**
   * The overdue rows, oldest lease first (the partial `(leaseExpiresAt, id)`
   * index): `running` whose lease ran out, `queued` that no worker claimed in
   * time. A read only: two sweepers may see the same row, and the one
   * conditional write below lets exactly one of them act on it.
   */
  async findStale(
    input: { limit: number; now: Date },
    tx: DatabaseClient = db,
  ): Promise<StaleAiMediaJob[]> {
    return await tx
      .select({
        attempt: aiMediaJobModel.attempt,
        leaseExpiresAt: aiMediaJobModel.leaseExpiresAt,
        queuedAt: aiMediaJobModel.queuedAt,
        id: aiMediaJobModel.id,
        // `importedFileIds`: what a failed row leaves behind (`filesMadeByAiMediaJob`).
        input: aiMediaJobModel.input,
        kind: aiMediaJobModel.kind,
        progress: aiMediaJobModel.progress,
        providerTaskId: aiMediaJobModel.providerTaskId,
        resultFileIds: aiMediaJobModel.resultFileIds,
        status: aiMediaJobModel.status,
        workspaceId: aiMediaJobModel.workspaceId,
      })
      .from(aiMediaJobModel)
      .where(
        and(
          inArray(aiMediaJobModel.status, ["queued", "running"]),
          lt(aiMediaJobModel.leaseExpiresAt, input.now),
        ),
      )
      .orderBy(aiMediaJobModel.leaseExpiresAt, aiMediaJobModel.id)
      .limit(input.limit)
  },

  /**
   * Gives an overdue row back to the queue: `queued` again with a fresh grace
   * period. `true` for the one caller whose write landed (it enqueues the job);
   * `false` when the row moved on (claimed, renewed, settled, taken by another
   * sweeper).
   */
  async requeueStale(
    input: StaleFence,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        status: "queued",
        leaseExpiresAt: new Date(
          input.now.getTime() + AI_MEDIA_JOB_QUEUED_GRACE_MS,
        ),
        // A lost run enters the queue now; a queued row that is only enqueued
        // again keeps the time it first waited from.
        ...(input.status === "running" ? { queuedAt: input.now } : {}),
      })
      .where(staleWhere(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },

  /** Ends an overdue row as `failed`; same `true`/`false` rule as `requeueStale`. */
  async failStale(
    input: StaleFence & { errorCode: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(aiMediaJobModel)
      .set({
        status: "failed",
        errorCode: input.errorCode,
        leaseExpiresAt: null,
      })
      .where(staleWhere(input))
      .returning({ id: aiMediaJobModel.id })
    return rows.length > 0
  },
}

type StaleFence = {
  id: string
  now: Date
  attempt: number
  status: "queued" | "running"
}

const runningClaim = (input: AiMediaJobFence) =>
  and(
    eq(aiMediaJobModel.id, input.id),
    eq(aiMediaJobModel.status, "running"),
    eq(aiMediaJobModel.attempt, input.attempt),
  )

// Compares the lease with `now` instead of the value the sweeper read: a
// renewal or a requeue by another sweeper moves it past `now`, so this refuses.
const staleWhere = (input: StaleFence) =>
  and(
    eq(aiMediaJobModel.id, input.id),
    eq(aiMediaJobModel.status, input.status),
    eq(aiMediaJobModel.attempt, input.attempt),
    lt(aiMediaJobModel.leaseExpiresAt, input.now),
  )

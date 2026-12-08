import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "../../client"
import type {
  TemporaryFileErrorCode,
  TemporaryFilePurpose,
  TemporaryFileStatus,
} from "../../partials/temporary-file"
import { temporaryFileModel as file } from "../../schema"
import type { TemporaryFileModel } from "../../types"

/** A file that still holds a slot against the admission limits. */
const UNFINISHED_STATUSES = [
  "awaitingUpload",
  "queued",
  "processing",
] as const satisfies readonly TemporaryFileStatus[]

/** Statuses that keep a row with no deadline: the file is at the destination, or may be. */
const ORPHANABLE_STATUSES = [
  "succeeded",
  "outcomeUnknown",
] as const satisfies readonly TemporaryFileStatus[]

type InsertAwaitingTemporaryFileInput = {
  /** Chosen by the caller when the storage path is derived from it; generated otherwise. */
  id?: string
  workspaceId: string
  /** Null for a purpose that belongs to the workspace, not to an inbox. */
  inboxId: string | null
  createdByUserId: string | null
  purpose: TemporaryFilePurpose
  storagePath: string
  originalFileName: string
  mimeType: string
  sizeBytes: string
  presignExpiresAt: Date
  storageFinalizeAfter: Date
  /** When the upload expires if it is never completed. */
  nextActionAt: Date
  destinationScopeKey: string | null
  destinationName: string | null
  metadata?: Record<string, unknown>
}

type TemporaryFileScope = {
  id: string
  workspaceId: string
  /** Set for an inbox-scoped purpose: the row must belong to that inbox. */
  inboxId?: string
}

/** Fields a transition may change; omitted (`undefined`) keys keep their value. */
export type TemporaryFilePatch = {
  status: TemporaryFileStatus
  revision: number
  leaseExpiresAt?: Date | null
  nextActionAt?: Date | null
  storageETag?: string | null
  verifiedAt?: Date | null
  externalId?: string | null
  errorCode?: TemporaryFileErrorCode | null
  finishedAt?: Date | null
  storageCleanupAt?: Date | null
  deleteAfterAt?: Date | null
}

/** The row version a transition is compared against (CAS). */
type TemporaryFileVersion = {
  id: string
  status: TemporaryFileStatus
  revision: number
}

type TransitionTemporaryFileInput = {
  from: TemporaryFileVersion
  patch: TemporaryFilePatch
}

type TemporaryFileUnfinishedCounts = {
  inbox: number
  workspace: number
}

/**
 * Position after the last row of a sweep page: the deadline the sweep orders by
 * and the row's `id`. Every deadline is written from a JS `Date` (milliseconds),
 * so reading it back is exact.
 */
export type TemporaryFileSweepCursor = {
  at: Date
  id: string
}

/** One bounded page of a sweep; `after` continues the previous page. */
export type TemporaryFileSweepPage<TCursor = TemporaryFileSweepCursor> = {
  limit: number
  after?: TCursor
}

/** The position after the last row of an id-ordered sweep page. */
export type TemporaryFileIdCursor = { id: string }

/** A page of rows; `next` continues it and is absent once the sweep has no more rows. */
export type TemporaryFileSweepResult<TCursor = TemporaryFileSweepCursor> = {
  rows: TemporaryFileModel[]
  next?: TCursor
}

type SweepWhere = ReturnType<typeof and>
type SweepDeadline = "nextActionAt" | "storageCleanupAt" | "deleteAfterAt"

export const temporaryFileRepository = {
  /**
   * Starts at `awaitingUpload`, revision 0, generation 0 (the column defaults,
   * written explicitly so a reader of the code sees them).
   */
  async insertAwaiting(
    input: InsertAwaitingTemporaryFileInput,
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel> {
    const [row] = await tx
      .insert(file)
      .values({
        ...input,
        status: "awaitingUpload",
        revision: 0,
        enqueueGeneration: 0,
        metadata: input.metadata ?? {},
      })
      .returning()
    return row
  },

  /** Scoped to the workspace, and to the inbox when given: a foreign or mismatched id is `null`. */
  async findById(
    input: TemporaryFileScope,
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel | null> {
    const [row] = await tx
      .select()
      .from(file)
      .where(
        and(
          eq(file.id, input.id),
          eq(file.workspaceId, input.workspaceId),
          input.inboxId ? eq(file.inboxId, input.inboxId) : undefined,
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** The file that produced a destination's file, scoped to the workspace and inbox. */
  async findByExternalId(
    input: {
      purpose: TemporaryFilePurpose
      workspaceId: string
      inboxId: string
      externalId: string
    },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel | null> {
    const row = await tx.query.temporaryFileModel.findFirst({
      where: {
        externalId: input.externalId,
        purpose: input.purpose,
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      },
    })
    return row ?? null
  },

  /** Newest first, capped: the caller joins these with the destination's own listing. */
  async listByInbox(
    input: {
      purpose: TemporaryFilePurpose
      workspaceId: string
      inboxId: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel[]> {
    return await tx
      .select()
      .from(file)
      .where(
        and(
          eq(file.purpose, input.purpose),
          eq(file.workspaceId, input.workspaceId),
          eq(file.inboxId, input.inboxId),
        ),
      )
      .orderBy(desc(file.createdAt), desc(file.id))
      .limit(input.limit)
  },

  /**
   * Compare-and-set: applies `patch` only while the row is still at
   * `from.status` / `from.revision`. Returns the updated row, or `null` for the
   * loser of a race (or a deleted row).
   */
  async transition(
    input: TransitionTemporaryFileInput,
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel | null> {
    const [row] = await tx
      .update(file)
      .set(input.patch)
      .where(
        and(
          eq(file.id, input.from.id),
          eq(file.status, input.from.status),
          eq(file.revision, input.from.revision),
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Recovery re-enqueue of a job that never ran: bumps `enqueueGeneration`
   * (part of the queue job id) only at the expected version, generation included,
   * so two recovery passes from one snapshot cannot both win and enqueue twice,
   * and moves `nextActionAt` on. `null` when the row moved on.
   */
  async bumpEnqueueGeneration(
    input: {
      from: TemporaryFileVersion & { enqueueGeneration: number }
      nextActionAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileModel | null> {
    const { from } = input
    const [row] = await tx
      .update(file)
      .set({
        enqueueGeneration: sql`${file.enqueueGeneration} + 1`,
        nextActionAt: input.nextActionAt,
      })
      .where(
        and(
          eq(file.id, from.id),
          eq(file.status, from.status),
          eq(file.revision, from.revision),
          eq(file.enqueueGeneration, from.enqueueGeneration),
        ),
      )
      .returning()
    return row ?? null
  },

  /** Unfinished files of one purpose in the inbox and in its workspace, for the admission limits. */
  async countUnfinished(
    input: {
      purpose: TemporaryFilePurpose
      workspaceId: string
      /** Counted apart when given; a workspace-scoped purpose has none. */
      inboxId?: string
    },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileUnfinishedCounts> {
    const [row] = await tx
      .select({
        inbox: input.inboxId
          ? sql<number>`count(*) filter (where ${eq(file.inboxId, input.inboxId)})::int`
          : sql<number>`0`,
        workspace: sql<number>`count(*)::int`,
      })
      .from(file)
      .where(
        and(
          eq(file.purpose, input.purpose),
          eq(file.workspaceId, input.workspaceId),
          inArray(file.status, UNFINISHED_STATUSES),
        ),
      )
    return row
  },

  /**
   * Unfinished rows whose next action is due at `now`: an upload never
   * completed, a queued file whose job is lost or stuck, a `processing` one whose
   * lease ran out. The caller acts by `status`.
   */
  async listDue(
    input: TemporaryFileSweepPage & { now: Date },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileSweepResult> {
    return await sweepPage(
      and(
        inArray(file.status, UNFINISHED_STATUSES),
        lte(file.nextActionAt, input.now),
      ),
      "nextActionAt",
      input,
      tx,
    )
  },

  /** Rows whose object is not yet known deleted and whose next delete is due. */
  async listPendingStorageCleanup(
    input: TemporaryFileSweepPage & { now: Date },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileSweepResult> {
    return await sweepPage(
      and(isNull(file.storageDeletedAt), lte(file.storageCleanupAt, input.now)),
      "storageCleanupAt",
      input,
      tx,
    )
  },

  /** Rows whose storage is clean and whose retention has passed. */
  async listDeletable(
    input: TemporaryFileSweepPage & { now: Date },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileSweepResult> {
    return await sweepPage(
      and(isNotNull(file.storageDeletedAt), lte(file.deleteAfterAt, input.now)),
      "deleteAfterAt",
      input,
      tx,
    )
  },

  /**
   * Moves the next action later without changing the row's version, so a job that
   * read the row can still claim it. `false` when the row moved on. A sweep that
   * leaves a row alone calls this, so the row stops heading every run.
   */
  async postponeNextAction(
    input: { from: TemporaryFileVersion; nextActionAt: Date },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(file)
      .set({ nextActionAt: input.nextActionAt })
      .where(
        and(
          eq(file.id, input.from.id),
          eq(file.status, input.from.status),
          eq(file.revision, input.from.revision),
        ),
      )
      .returning({ id: file.id })
    return rows.length > 0
  },

  /**
   * Finished rows of the given (inbox-scoped) purposes whose inbox is gone and
   * that nothing will ever delete: no `deleteAfterAt`. Paged by `id`.
   */
  async listOrphaned(
    input: TemporaryFileSweepPage<TemporaryFileIdCursor> & {
      purposes: TemporaryFilePurpose[]
    },
    tx: DatabaseClient = db,
  ): Promise<TemporaryFileSweepResult<TemporaryFileIdCursor>> {
    const rows = await tx
      .select()
      .from(file)
      .where(
        and(
          isNull(file.inboxId),
          isNull(file.deleteAfterAt),
          inArray(file.status, ORPHANABLE_STATUSES),
          inArray(file.purpose, input.purposes),
          input.after ? gt(file.id, input.after.id) : undefined,
        ),
      )
      .orderBy(asc(file.id))
      .limit(input.limit)
    const last = rows.at(-1)
    return {
      rows,
      next: rows.length === input.limit && last ? { id: last.id } : undefined,
    }
  },

  /** The next attempt to delete the object. A no-op once it is known gone. */
  async scheduleStorageCleanup(
    input: { id: string; at: Date },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(file)
      .set({ storageCleanupAt: input.at })
      .where(and(eq(file.id, input.id), isNull(file.storageDeletedAt)))
  },

  /** The object is deleted for good. Callers set it only after the late-PUT guard. */
  async markStorageDeleted(
    input: { id: string; deletedAt: Date },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(file)
      .set({ storageDeletedAt: input.deletedAt, storageCleanupAt: null })
      .where(and(eq(file.id, input.id), isNull(file.storageDeletedAt)))
  },

  /**
   * The destination's copy is gone (or the owner cleared a failed file): the row
   * may be deleted from `deleteAfterAt` on, once its storage is clean. Never moves
   * a deadline later, and merges `metadata` into the column.
   */
  async markRemoved(
    input: {
      id: string
      workspaceId: string
      deleteAfterAt: Date
      metadata?: Record<string, unknown>
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(file)
      .set({
        deleteAfterAt: sql`LEAST(${file.deleteAfterAt}, ${input.deleteAfterAt.toISOString()}::timestamptz)`,
        ...(input.metadata
          ? {
              metadata: sql`${file.metadata} || ${JSON.stringify(input.metadata)}::jsonb`,
            }
          : {}),
      })
      .where(
        and(eq(file.id, input.id), eq(file.workspaceId, input.workspaceId)),
      )
  },

  /** Deletes the row only once its storage is clean; `false` when it is not. */
  async deleteStorageCleaned(
    id: string,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(file)
      .where(and(eq(file.id, id), isNotNull(file.storageDeletedAt)))
      .returning({ id: file.id })
    return rows.length > 0
  },

  /** One bounded batch of a workspace's files (workspace purge). */
  async listWorkspaceBatch(
    input: { workspaceId: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<Pick<TemporaryFileModel, "id" | "storagePath">[]> {
    return await tx
      .select({ id: file.id, storagePath: file.storagePath })
      .from(file)
      .where(eq(file.workspaceId, input.workspaceId))
      .limit(input.limit)
  },

  async deleteById(id: string, tx: DatabaseClient = db): Promise<void> {
    await tx.delete(file).where(eq(file.id, id))
  },
}

/**
 * One page of a sweep: rows past `page.after` in `(deadline, id)` order. `next`
 * is set when the page is full, so a longer sweep continues from it.
 */
async function sweepPage(
  where: SweepWhere,
  deadlineKey: SweepDeadline,
  page: TemporaryFileSweepPage,
  tx: DatabaseClient,
): Promise<TemporaryFileSweepResult> {
  const { after } = page
  const deadline = file[deadlineKey]
  const rows = await tx
    .select()
    .from(file)
    .where(
      and(
        where,
        after
          ? sql`(${deadline}, ${file.id}) > (${after.at.toISOString()}::timestamptz, ${after.id}::bigint)`
          : undefined,
      ),
    )
    .orderBy(asc(deadline), asc(file.id))
    .limit(page.limit)
  const last = rows.at(-1)
  const at = last?.[deadlineKey]
  return {
    rows,
    next:
      rows.length === page.limit && last && at
        ? { at, id: last.id }
        : undefined,
  }
}

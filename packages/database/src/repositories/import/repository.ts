import {
  and,
  count,
  type DatabaseClient,
  db,
  eq,
  inArray,
  sql,
} from "../../client"
import type { ImportResultSummary, ImportStatus } from "../../partials"
import { type ImportErrorSample, importModel, userModel } from "../../schema"
import { agoMs } from "../send-lease"

type ImportInsert = typeof importModel.$inferInsert

/** The statuses in which an import still occupies its slot. */
const ACTIVE_STATUSES: ImportStatus[] = ["pending", "processing"]

/** What a run reports when it ends. */
export type ImportFinalization = {
  importId: string
  /** The token of the run that writes this: any other run's write changes nothing. */
  claimToken: string
  /** `cancelled` is a stop the owner asked for; `failed` carries `errorMessage`. */
  status: Extract<ImportStatus, "completed" | "cancelled" | "failed">
  counters: { processed: number; success: number; failed: number }
  errorSample: ImportErrorSample[]
  errorMessage: string | null
  resultSummary: ImportResultSummary
}

/** What a conversion-events import reports beyond the shared list columns. */
export type ConversionEventImportDetails = {
  id: string
  inboxId: string | null
  resultSummary: ImportResultSummary
  cancelRequestedAt: Date | null
  /** Only `dryRun` and `startedVia` are read from the stored settings. */
  dryRun: boolean
  /** Who started it, from the marker written at start; undefined on an import that predates it. */
  startedVia: "member" | "api" | undefined
  /** Name of the member who started it; null when the member is gone. */
  startedByName: string | null
}

export type ImportCancelOutcome = "cancelled" | "requested"

const conversionEventImportsLockKey = (workspaceId: string): string =>
  `conversionEventImports:${workspaceId}`

/** The import while it is `processing` under this run's own claim: the only state a run may write in. */
const ownedRun = (input: { importId: string; claimToken: string }) =>
  and(
    eq(importModel.id, input.importId),
    eq(importModel.status, "processing"),
    eq(importModel.claimToken, input.claimToken),
  )

/**
 * Single-purpose reads of an `Import` row, plus the lifecycle writes of the
 * conversion-events import. Its terminal states are immutable: every write that
 * ends a run is conditional on the row still being `processing`.
 */
export const importRepository = {
  /**
   * The conversion-events columns of the given imports (one keyed read of a
   * page), scoped to the workspace. `dryRun` is read from the stored settings in
   * code, not SQL.
   */
  async findConversionEventDetails(
    input: { workspaceId: string; ids: string[] },
    tx: DatabaseClient = db,
  ): Promise<ConversionEventImportDetails[]> {
    if (input.ids.length === 0) {
      return []
    }
    const rows = await tx
      .select({
        id: importModel.id,
        inboxId: importModel.inboxId,
        resultSummary: importModel.resultSummary,
        cancelRequestedAt: importModel.cancelRequestedAt,
        meta: importModel.meta,
        startedByName: userModel.name,
      })
      .from(importModel)
      .leftJoin(userModel, eq(userModel.id, importModel.userId))
      .where(
        and(
          eq(importModel.workspaceId, input.workspaceId),
          inArray(importModel.id, input.ids),
        ),
      )
    return rows.map(({ meta, ...row }) => ({
      ...row,
      dryRun: "dryRun" in meta && meta.dryRun === true,
      startedVia:
        "startedVia" in meta &&
        (meta.startedVia === "member" || meta.startedVia === "api")
          ? meta.startedVia
          : undefined,
    }))
  },

  /**
   * Resolves an `Import`'s owning workspace by id. Runs inside the
   * blocked-owner-guard fast path (`apps/worker/src/lib/resolve-workspace-id.ts`)
   * — must stay one indexed primary-key read projecting only `workspaceId`, and
   * must never throw (the guard treats `undefined` as fail-open, per AGENTS.md
   * invariant 15).
   *
   * Follow-up: the `AI_WORKSPACE_SCOPES` union in
   * `ai-workspace-scope/repository.ts` is close to a general "resolve
   * workspace by record id" registry; folding `importId` into a renamed
   * `workspaceScopeRepository` would remove this one-off method.
   */
  async findWorkspaceId(
    props: { id: string },
    tx: DatabaseClient = db,
  ): Promise<string | undefined> {
    const row = await tx.query.importModel.findFirst({
      where: { id: props.id },
      columns: { workspaceId: true },
    })
    return row?.workspaceId
  },

  /**
   * Serializes the creators of conversion-events imports of one workspace until
   * the end of the caller's transaction, then counts the imports still active.
   * The cap check and the insert that follows are therefore one decision: two
   * concurrent creates cannot both see room for the last slot.
   */
  async lockAndCountActiveConversionEvents(
    workspaceId: string,
    tx: DatabaseClient,
  ): Promise<number> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${conversionEventImportsLockKey(workspaceId)}, 0))`,
    )
    const [row] = await tx
      .select({ value: count() })
      .from(importModel)
      .where(
        and(
          eq(importModel.workspaceId, workspaceId),
          eq(importModel.type, "conversionEvents"),
          inArray(importModel.status, ACTIVE_STATUSES),
        ),
      )
    return row?.value ?? 0
  },

  async insert(values: ImportInsert, tx: DatabaseClient = db) {
    const [row] = await tx.insert(importModel).values(values).returning()
    return row ?? null
  },

  /**
   * Takes the run of a conversion-events import: `pending` to `processing`, or a
   * `processing` run whose last write is older than `staleBefore` (its worker
   * died: the row is touched by every progress flush). Exactly one concurrent
   * caller gets the row; any other, and a cancelled or finished import, gets
   * false. Every claim stores the caller's `claimToken`, the owner of every later
   * write of the run: a worker that stalled and lost the run writes nothing. A stale run whose cancel was requested is not run again: it ends as
   * `cancelled` here, with the counters of its last flush.
   */
  async claimConversionEventsRun(
    input: { importId: string; staleAfterMs: number; claimToken: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const scope = and(
      eq(importModel.id, input.importId),
      eq(importModel.type, "conversionEvents"),
    )
    await tx
      .update(importModel)
      .set({ status: "cancelled", completedAt: sql`CURRENT_TIMESTAMP` })
      .where(
        and(
          scope,
          eq(importModel.status, "processing"),
          sql`${importModel.updatedAt} < ${agoMs(input.staleAfterMs)}`,
          sql`${importModel.cancelRequestedAt} IS NOT NULL`,
        ),
      )
    const [row] = await tx
      .update(importModel)
      .set({ status: "processing", claimToken: input.claimToken })
      .where(
        and(
          scope,
          sql`(${importModel.status} = 'pending' OR (${importModel.status} = 'processing' AND ${importModel.updatedAt} < ${agoMs(input.staleAfterMs)}))`,
        ),
      )
      .returning({ id: importModel.id })
    return row !== undefined
  },

  /**
   * Whether the run of this import must stop: a cancel was requested, or the row
   * is no longer this run's (another worker took it over, finished or cancelled
   * it), so this run is a stale one and must not write on.
   */
  async isRunStopRequested(
    input: { importId: string; claimToken: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({
        stop: sql<boolean>`(${importModel.cancelRequestedAt} IS NOT NULL OR ${importModel.status} <> 'processing' OR ${importModel.claimToken} IS DISTINCT FROM ${input.claimToken})`,
      })
      .from(importModel)
      .where(eq(importModel.id, input.importId))
    return row?.stop ?? true
  },

  /**
   * Whether this run still owns the import, and keeps it so until the caller's
   * transaction ends: the row is read `FOR SHARE`, so a takeover (an `UPDATE` of
   * the claim) waits for the batch being written, and a batch started by a run
   * that has already lost the import is refused. A cancel request does not
   * refuse a batch (the run ends between batches).
   */
  async holdsRun(
    input: { importId: string; claimToken: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: importModel.id })
      .from(importModel)
      .where(ownedRun(input))
      .for("share")
    return row !== undefined
  },

  /**
   * Cancels a conversion-events import. A `pending` one has no run to stop, so
   * it goes straight to `cancelled`; a `processing` one only records the
   * request, and its worker ends it between two batches. Null when the import is
   * not in the workspace or already finished.
   */
  async requestConversionEventsCancel(
    input: { workspaceId: string; importId: string },
    tx: DatabaseClient = db,
  ): Promise<ImportCancelOutcome | null> {
    const scope = and(
      eq(importModel.id, input.importId),
      eq(importModel.workspaceId, input.workspaceId),
      eq(importModel.type, "conversionEvents"),
    )
    const [cancelled] = await tx
      .update(importModel)
      .set({
        status: "cancelled",
        cancelRequestedAt: sql`CURRENT_TIMESTAMP`,
        completedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(and(scope, eq(importModel.status, "pending")))
      .returning({ id: importModel.id })
    if (cancelled) {
      return "cancelled"
    }
    const [requested] = await tx
      .update(importModel)
      .set({
        cancelRequestedAt: sql`COALESCE(${importModel.cancelRequestedAt}, CURRENT_TIMESTAMP)`,
      })
      .where(and(scope, eq(importModel.status, "processing")))
      .returning({ id: importModel.id })
    return requested ? "requested" : null
  },

  /**
   * Writes the terminal state of a run, only while the import is still
   * `processing` under the run's own claim: a finished or cancelled import never
   * changes again, and a run that lost the import (a takeover) writes nothing.
   * False when the row was already terminal or is another run's.
   */
  async finalizeProcessing(
    input: ImportFinalization,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .update(importModel)
      .set({
        status: input.status,
        completedAt: sql`CURRENT_TIMESTAMP`,
        totalCount: input.counters.processed,
        processedCount: input.counters.processed,
        successCount: input.counters.success,
        failedCount: input.counters.failed,
        errorSample: input.errorSample,
        errorMessage: input.errorMessage,
        resultSummary: input.resultSummary,
      })
      .where(ownedRun(input))
      .returning({ id: importModel.id })
    return row !== undefined
  },

  /**
   * Ends a conversion-events run that failed outside the pipeline's own error
   * handling, only while it is `processing` under the run's own claim: the
   * counters of its last flush stay. A pending import is left for the recovery
   * sweep to retry; a finished one, or one another run took over, is never
   * rewritten.
   */
  async failProcessing(
    input: { importId: string; errorMessage: string; claimToken: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .update(importModel)
      .set({
        status: "failed",
        completedAt: sql`CURRENT_TIMESTAMP`,
        errorMessage: input.errorMessage,
      })
      .where(and(ownedRun(input), eq(importModel.type, "conversionEvents")))
      .returning({ id: importModel.id })
    return row !== undefined
  },

  /**
   * Hands a running conversion-events import back without ending it: `pending`
   * again, so its next run (a delayed job) claims it; or `cancelled` when a cancel
   * was requested meanwhile. Only while it is `processing` under the run's own
   * claim. Returns the new status, or null when this run does not own the import.
   */
  async requeueProcessing(
    input: { importId: string; claimToken: string },
    tx: DatabaseClient = db,
  ): Promise<"pending" | "cancelled" | null> {
    const [row] = await tx
      .update(importModel)
      .set({
        status: sql`CASE WHEN ${importModel.cancelRequestedAt} IS NULL THEN 'pending' ELSE 'cancelled' END::"importStatus"`,
        completedAt: sql`CASE WHEN ${importModel.cancelRequestedAt} IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END`,
      })
      .where(and(ownedRun(input), eq(importModel.type, "conversionEvents")))
      .returning({ status: importModel.status })
    return row && (row.status === "pending" || row.status === "cancelled")
      ? row.status
      : null
  },

  /**
   * Moves imports a sweep chose to skip to the back of the stalled queue (the
   * oldest are listed first), so a frozen workspace's imports cannot occupy the
   * window run after run.
   */
  async touchStalled(ids: string[], tx: DatabaseClient = db): Promise<void> {
    if (ids.length === 0) {
      return
    }
    await tx
      .update(importModel)
      .set({ updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(inArray(importModel.id, ids))
  },

  /**
   * Conversion-events imports that no worker is running: `pending` ones whose
   * job was never queued or got lost, and `processing` ones whose worker died
   * (no write since `olderThan`). Oldest first.
   */
  async listStalledConversionEvents(
    input: { olderThanMs: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<{ id: string; workspaceId: string; updatedAt: Date }[]> {
    return await tx
      .select({
        id: importModel.id,
        workspaceId: importModel.workspaceId,
        updatedAt: importModel.updatedAt,
      })
      .from(importModel)
      .where(
        and(
          eq(importModel.type, "conversionEvents"),
          inArray(importModel.status, ACTIVE_STATUSES),
          sql`${importModel.updatedAt} < ${agoMs(input.olderThanMs)}`,
        ),
      )
      .orderBy(importModel.updatedAt)
      .limit(input.limit)
  },
}

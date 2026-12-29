import { createId } from "@chatbotx.io/utils"
import { type DatabaseClient, db, sql } from "../../client"
import { type AdsLeadListFilters, filterConditions } from "./lead-filters"

/** A running export that has not heartbeated this long is taken over. */
const STALE_RUNNING_MINUTES = 15

export const adsLeadExportStatuses = [
  "queued",
  "running",
  "ready",
  "failed",
  "invalidated",
  "expired",
] as const
export type AdsLeadExportStatus = (typeof adsLeadExportStatuses)[number]

export type AdsLeadExportRow = {
  id: string
  workspaceId: string
  status: AdsLeadExportStatus
  filterShape: AdsLeadListFilters
  snapshotAt: Date
  rowCount: number | null
  expiresAt: Date | null
  invalidatedAt: Date | null
  failureReason: string | null
  createdAt: Date
}

export type ClaimedExport = {
  id: string
  workspaceId: string
  filterShape: Record<string, unknown>
  snapshotAt: Date
  /** The key this attempt writes to, recorded before anything is uploaded. */
  attemptKey: string
  /** The key a taken-over attempt had, to delete. */
  previousKey: string | null
}

export type ExportLeadRow = {
  id: string
  state: string
  source: string
  network: string
  formId: string | null
  formName: string | null
  adId: string | null
  adName: string | null
  campaignId: string | null
  campaignName: string | null
  contactId: string | null
  status: string
  value: string | null
  currency: string | null
  isTest: boolean
  submittedAt: Date | null
  receivedAt: Date | null
  answers: { name: string; values: string[] }[] | null
}

const exportBarrierKey = (workspaceId: string) =>
  sql`hashtextextended(${`ads-lead-export:${workspaceId}`}, 0)`

const columns =
  () => sql`"id"::text AS "id", "workspaceId"::text AS "workspaceId", "status", "filterShape",
  "snapshotAt", "rowCount", "expiresAt", "invalidatedAt", "failureReason", "createdAt"`

/** The state of lead exports: a snapshot of a filter written to private storage with a short expiry. */
export const adsLeadExportRepository = {
  async create(
    input: {
      workspaceId: string
      requestedByUserId: string | null
      filterShape: Record<string, unknown>
    },
    tx: DatabaseClient,
  ): Promise<AdsLeadExportRow> {
    // Waits for an erasure of the workspace that is committing, so the file is never read
    // from rows an erasure is still about to scrub (erasures take the same lock exclusively).
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(${exportBarrierKey(input.workspaceId)})`,
    )
    const result = await tx.execute<AdsLeadExportRow>(sql`
      INSERT INTO "AdsLeadExport" ("id", "workspaceId", "requestedByUserId", "status", "filterShape", "snapshotAt")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.requestedByUserId}::bigint, 'queued',
        ${JSON.stringify(input.filterShape)}::jsonb, now())
      RETURNING ${columns()}
    `)
    const [row] = result.rows
    if (!row) {
      throw new Error("export row was not created")
    }
    return row
  },

  async findOne(input: {
    workspaceId: string
    exportId: string
  }): Promise<(AdsLeadExportRow & { storageKey: string | null }) | null> {
    const result = await db.execute<
      AdsLeadExportRow & { storageKey: string | null }
    >(sql`
      SELECT ${columns()}, "storageKey" FROM "AdsLeadExport"
      WHERE "id" = ${input.exportId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
    `)
    return result.rows[0] ?? null
  },

  /**
   * Takes the oldest export that waits (or whose run stopped heartbeating) and records this
   * attempt's own storage key on it before anything is uploaded, so a takeover fences the old
   * attempt and an object that is left behind can always be found from the row.
   */
  async claimNext(attemptToken: string): Promise<ClaimedExport | null> {
    const result = await db.execute<{
      id: string
      workspaceId: string
      filterShape: Record<string, unknown>
      snapshotAt: Date
      attemptKey: string
      previousKey: string | null
    }>(sql`
      WITH picked AS (
        SELECT "id", "storageKey" AS "previousKey" FROM "AdsLeadExport"
        WHERE "invalidatedAt" IS NULL AND (
          "status" = 'queued'
          OR ("status" = 'running' AND "updatedAt" < now() - make_interval(mins => ${STALE_RUNNING_MINUTES}))
        )
        AND NOT EXISTS (
          SELECT 1 FROM "Workspace" AS workspace
          WHERE workspace."id" = "AdsLeadExport"."workspaceId" AND workspace."purgeStartedAt" IS NOT NULL
        )
        ORDER BY "id" FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE "AdsLeadExport" AS export
      SET "status" = 'running', "updatedAt" = now(),
          "storageKey" = 'lead-exports/' || export."workspaceId"::text || '/' || export."id"::text || '/' || ${attemptToken}::text || '.csv'
      FROM picked WHERE export."id" = picked."id"
      RETURNING export."id"::text AS "id", export."workspaceId"::text AS "workspaceId", export."filterShape",
        export."snapshotAt", export."storageKey" AS "attemptKey", picked."previousKey"
    `)
    return result.rows[0] ?? null
  },

  /** Proof of life of the attempt; false when it was taken over or the export was invalidated. */
  async heartbeat(input: { id: string; attemptKey: string }): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "AdsLeadExport" SET "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "status" = 'running' AND "storageKey" = ${input.attemptKey}
        AND "invalidatedAt" IS NULL
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** Publishes the file, only while this attempt still owns the export and nothing invalidated it. */
  async publish(input: {
    id: string
    attemptKey: string
    rowCount: number
    expiresInHours: number
  }): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "AdsLeadExport"
      SET "status" = 'ready', "rowCount" = ${input.rowCount},
          "expiresAt" = now() + make_interval(hours => ${input.expiresInHours}), "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "status" = 'running' AND "storageKey" = ${input.attemptKey}
        AND "invalidatedAt" IS NULL
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** Ends the attempt without a file; the object (if any) is left to the cleanup, found by the recorded key. */
  async fail(input: {
    id: string
    attemptKey: string
    reason: string
  }): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadExport"
      SET "status" = CASE WHEN "invalidatedAt" IS NOT NULL THEN 'invalidated' ELSE 'failed' END,
          "failureReason" = ${input.reason}, "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "status" = 'running' AND "storageKey" = ${input.attemptKey}
    `)
  },

  /**
   * An erasure may have reached answers a file holds: every export that could contain a lead
   * (queued, running or ready, snapshotted at or after `since`; all of them when null) is
   * invalidated. A running attempt sees it on its next heartbeat and a ready file is deleted
   * by the cleanup; a download is refused from this moment.
   */
  async invalidateForErasure(
    input: { workspaceId: string; since: Date | null },
    tx: DatabaseClient,
  ): Promise<void> {
    // Exclusive: a export being created waits for this erasure, and this erasure waits for it.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${exportBarrierKey(input.workspaceId)})`,
    )
    await tx.execute(sql`
      UPDATE "AdsLeadExport" SET "invalidatedAt" = now(), "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint
        AND "status" IN ('queued', 'running', 'ready') AND "invalidatedAt" IS NULL
        AND (${input.since}::timestamptz IS NULL OR "snapshotAt" >= ${input.since}::timestamptz)
    `)
  },

  /** Exports whose stored object has to go: expired, invalidated or failed ones that still name a key. */
  async listCleanup(
    limit: number,
  ): Promise<{ id: string; workspaceId: string; storageKey: string }[]> {
    const result = await db.execute<{
      id: string
      workspaceId: string
      storageKey: string
    }>(sql`
      SELECT "id"::text AS "id", "workspaceId"::text AS "workspaceId", "storageKey"
      FROM "AdsLeadExport"
      WHERE "storageKey" IS NOT NULL AND (
        "status" IN ('failed', 'invalidated', 'expired')
        OR ("status" = 'ready' AND ("expiresAt" < now() OR "invalidatedAt" IS NOT NULL))
        OR ("status" = 'running' AND "invalidatedAt" IS NOT NULL
            AND "updatedAt" < now() - make_interval(mins => ${STALE_RUNNING_MINUTES}))
      )
      ORDER BY "id" LIMIT ${limit}
    `)
    return result.rows
  },

  /** After the object is deleted: the row keeps its history and drops the key. */
  async finishCleanup(input: {
    id: string
    storageKey: string
  }): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadExport"
      SET "storageKey" = NULL,
          "status" = CASE WHEN "invalidatedAt" IS NOT NULL THEN 'invalidated' WHEN "status" = 'failed' THEN 'failed' ELSE 'expired' END,
          "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "storageKey" = ${input.storageKey}
    `)
  },

  /**
   * Gives a claim back when the previous attempt's object could not be deleted: the old key
   * returns to the row (so it is never forgotten) and the export waits to be claimed again.
   */
  async releaseClaim(input: {
    id: string
    attemptKey: string
    previousKey: string
  }): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadExport"
      SET "status" = 'queued', "storageKey" = ${input.previousKey}, "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "storageKey" = ${input.attemptKey}
    `)
  },

  /** Exports invalidated before any attempt claimed them hold no object: they simply end. */
  async endInvalidatedQueued(): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadExport" SET "status" = 'invalidated', "updatedAt" = now()
      WHERE "status" = 'queued' AND "invalidatedAt" IS NOT NULL
    `)
  },

  /** The leads an export writes, by id, after `afterId`: the filter's rows at the time of the read, never erased ones. */
  async listLeadRows(input: {
    workspaceId: string
    filters: AdsLeadListFilters
    snapshotAt: Date
    afterId: string | null
    limit: number
  }): Promise<ExportLeadRow[]> {
    const result = await db.execute<ExportLeadRow>(sql`
      SELECT lead."id"::text AS "id", lead."state", lead."source", lead."network", lead."formId", lead."formName",
        lead."adId", lead."adName", lead."campaignId", lead."campaignName", lead."contactId"::text AS "contactId",
        lead."status", lead."value"::text AS "value", lead."currency", lead."isTest", lead."submittedAt",
        lead."receivedAt", lead."answers"
      FROM "FacebookLeadAdsLead" AS lead
      WHERE lead."workspaceId" = ${input.workspaceId}::bigint AND ${filterConditions(input.filters)}
        AND lead."erasedAt" IS NULL AND lead."state" <> 'quarantined'
        AND COALESCE(lead."receivedAt", lead."createdAt") <= ${input.snapshotAt}
        AND (${input.afterId}::bigint IS NULL OR lead."id" > ${input.afterId}::bigint)
      ORDER BY lead."id" ASC
      LIMIT ${input.limit}
    `)
    return result.rows
  },

  /** Rows of a workspace that still own a stored object, for the workspace purge (object first, then row). */
  async listWorkspaceObjects(
    input: { workspaceId: string; limit: number },
    tx: DatabaseClient,
  ): Promise<{ id: string; storageKey: string }[]> {
    const result = await tx.execute<{ id: string; storageKey: string }>(sql`
      SELECT "id"::text AS "id", "storageKey" FROM "AdsLeadExport"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "storageKey" IS NOT NULL
      ORDER BY "id" LIMIT ${input.limit}
    `)
    return result.rows
  },

  async deleteById(id: string, tx: DatabaseClient): Promise<void> {
    await tx.execute(
      sql`DELETE FROM "AdsLeadExport" WHERE "id" = ${id}::bigint`,
    )
  },
}

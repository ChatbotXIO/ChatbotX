import { createId } from "@chatbotx.io/utils"
import { db, sql } from "../../client"

/** Row of a Page's own cooldown, in the sync state table (a form never has this key). */
const PAGE_ROW = "*"
const LEASE_SECONDS = 120

type FormKey = { workspaceId: string; network: string; pageId: string }

export type RecoveryWindow = {
  /** Every lead submitted before this is known to have been read. */
  watermark: Date | null
  /** The end of a window that was started and not finished, if any. */
  windowEnd: Date | null
}

/**
 * What recovery has read of each lead form of a Page. `coverageWatermark` advances only after
 * every lead of a window was stored (or recognised as known or erased); `lastSeenAt` is the end
 * of the window in flight, so a run that ran out of time resumes with a smaller one. A lease and
 * a token fence concurrent runs; the cooldown of the Page's own row spaces interactive runs.
 */
export const adsLeadRecoveryRepository = {
  /**
   * Pages worth a scheduled catch-up: those with a Lead Ads automation and those recovery
   * already knows, least covered first. Bounded; the run takes as many as its budget allows.
   */
  async listCandidatePages(
    limit: number,
  ): Promise<{ workspaceId: string; pageId: string }[]> {
    const result = await db.execute<{
      workspaceId: string
      pageId: string
    }>(sql`
      SELECT page."workspaceId"::text AS "workspaceId", page."pageId"
      FROM (
        SELECT "workspaceId", "pageId" FROM "FacebookLeadAdsAutomation"
        UNION
        SELECT "workspaceId", "scopeKey" FROM "AdsLeadSyncState" WHERE "network" = 'meta'
        UNION
        SELECT "workspaceId", "pageId" FROM "IntegrationMessenger"
      ) AS page
      LEFT JOIN "AdsLeadSyncState" AS attempt
        ON attempt."workspaceId" = page."workspaceId" AND attempt."network" = 'meta'
        AND attempt."scopeKey" = page."pageId" AND attempt."formKey" = ${PAGE_ROW}
      ORDER BY attempt."updatedAt" ASC NULLS FIRST
      LIMIT ${limit}
    `)
    return result.rows
  },

  /** Gives every form of the Page a state row (a form seen for the first time starts uncovered). */
  async ensureForms(
    input: FormKey & { formIds: readonly string[] },
  ): Promise<void> {
    for (const formId of input.formIds) {
      await db.execute(sql`
        INSERT INTO "AdsLeadSyncState" ("id", "workspaceId", "network", "scopeKey", "formKey")
        VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.network}, ${input.pageId}, ${formId})
        ON CONFLICT ("workspaceId", "network", "scopeKey", "formKey") DO NOTHING
      `)
    }
  },

  /** The Page's forms, least covered first (a form never covered first), so every form gets its turn. */
  async listForms(input: FormKey): Promise<string[]> {
    const result = await db.execute<{ formKey: string }>(sql`
      SELECT "formKey" FROM "AdsLeadSyncState"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" <> ${PAGE_ROW}
      ORDER BY "coverageWatermark" ASC NULLS FIRST, "id" ASC
    `)
    return result.rows.map((row) => row.formKey)
  },

  /** Takes the form's lease; null when another run holds it. */
  async claimForm(
    input: FormKey & { formId: string; token: string },
  ): Promise<RecoveryWindow | null> {
    const result = await db.execute<{
      coverageWatermark: Date | null
      lastSeenAt: Date | null
    }>(sql`
      UPDATE "AdsLeadSyncState"
      SET "leaseUntil" = now() + make_interval(secs => ${LEASE_SECONDS}), "leaseToken" = ${input.token}, "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" = ${input.formId}
        AND ("leaseUntil" IS NULL OR "leaseUntil" < now())
      RETURNING "coverageWatermark", "lastSeenAt"
    `)
    const row = result.rows[0]
    return row
      ? { watermark: row.coverageWatermark, windowEnd: row.lastSeenAt }
      : null
  },

  /** Keeps the lease while a long window is read; false when the lease was lost. */
  async renewLease(
    input: FormKey & { formId: string; token: string },
  ): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "AdsLeadSyncState"
      SET "leaseUntil" = now() + make_interval(secs => ${LEASE_SECONDS}), "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" = ${input.formId} AND "leaseToken" = ${input.token}
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** Every lead of the window was stored: the watermark moves to its end. Fenced by the lease token. */
  async commitWindow(
    input: FormKey & { formId: string; token: string; windowEnd: Date },
  ): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "AdsLeadSyncState"
      SET "coverageWatermark" = ${input.windowEnd}, "lastSeenAt" = NULL, "lastFailureAt" = NULL,
          "failureReason" = NULL, "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" = ${input.formId} AND "leaseToken" = ${input.token}
      RETURNING "id"
    `)
    return result.rows.length > 0
  },

  /** The window in flight could not be finished in time: the next run tries a smaller one. */
  async shrinkWindow(
    input: FormKey & { formId: string; token: string; windowEnd: Date },
  ): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadSyncState" SET "lastSeenAt" = ${input.windowEnd}, "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" = ${input.formId} AND "leaseToken" = ${input.token}
    `)
  },

  /** Gives the lease back, with a plain category of what went wrong (never a message, which may carry personal data). */
  async release(
    input: FormKey & { formId: string; token: string; failure?: string },
  ): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadSyncState"
      SET "leaseUntil" = NULL, "leaseToken" = NULL, "updatedAt" = now(),
          "lastFailureAt" = CASE WHEN ${input.failure ?? null}::text IS NULL THEN "lastFailureAt" ELSE now() END,
          "failureReason" = CASE WHEN ${input.failure ?? null}::text IS NULL THEN "failureReason" ELSE ${input.failure ?? null} END
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "scopeKey" = ${input.pageId} AND "formKey" = ${input.formId} AND "leaseToken" = ${input.token}
    `)
  },

  /** Notes that the Page is being checked now, so the scheduled run takes the Pages in turn. */
  async touchPage(input: FormKey): Promise<void> {
    await db.execute(sql`
      INSERT INTO "AdsLeadSyncState" ("id", "workspaceId", "network", "scopeKey", "formKey")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.network}, ${input.pageId}, ${PAGE_ROW})
      ON CONFLICT ("workspaceId", "network", "scopeKey", "formKey")
      DO UPDATE SET "updatedAt" = now()
    `)
  },

  /** Notes that a Page could not be checked at all (its binding or token is unusable). */
  async recordPageFailure(input: FormKey & { failure: string }): Promise<void> {
    await db.execute(sql`
      INSERT INTO "AdsLeadSyncState" ("id", "workspaceId", "network", "scopeKey", "formKey", "lastFailureAt", "failureReason")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.network}, ${input.pageId}, ${PAGE_ROW}, now(), ${input.failure})
      ON CONFLICT ("workspaceId", "network", "scopeKey", "formKey")
      DO UPDATE SET "lastFailureAt" = now(), "failureReason" = ${input.failure}, "updatedAt" = now()
    `)
  },

  /** Starts the Page's cooldown for an interactive run; false while the previous one still runs its cooldown. */
  async startPageCooldown(
    input: FormKey & { seconds: number },
  ): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      INSERT INTO "AdsLeadSyncState" ("id", "workspaceId", "network", "scopeKey", "formKey", "cooldownUntil")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.network}, ${input.pageId}, ${PAGE_ROW},
        now() + make_interval(secs => ${input.seconds}))
      ON CONFLICT ("workspaceId", "network", "scopeKey", "formKey")
      DO UPDATE SET "cooldownUntil" = now() + make_interval(secs => ${input.seconds}), "updatedAt" = now()
      WHERE "AdsLeadSyncState"."cooldownUntil" IS NULL OR "AdsLeadSyncState"."cooldownUntil" < now()
      RETURNING "id"
    `)
    return result.rows.length > 0
  },
}

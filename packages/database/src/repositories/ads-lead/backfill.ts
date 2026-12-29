import { type DatabaseClient, db, sql } from "../../client"

const REMAINING_COUNT_CAP = 1_000_000
const BATCH_LOCK_TIMEOUT = "2s"
const BATCH_STATEMENT_TIMEOUT = "10s"

type BatchOutcome =
  /** The lease was taken over by another runner: nothing of this batch was kept. */
  | { kind: "lostLease" }
  /** Rows of this batch were filled; more may follow. */
  | { kind: "filled"; filled: number }
  /** A full sweep found nothing left to fill: the backfill is finished. */
  | { kind: "done" }
  /** The sweep reached the end but some rows were skipped (locked): start over from the beginning. */
  | { kind: "restarted" }

const rolloutBackfillDone = async (tx: DatabaseClient): Promise<boolean> => {
  const result = await tx.execute<{ done: boolean }>(sql`
    SELECT "backfillDoneAt" IS NOT NULL AS "done" FROM "AdsLeadRollout" WHERE "id" = 1
  `)
  return result.rows[0]?.done === true
}

/**
 * Fills "FacebookLeadAdsLead"."workspaceId" on rows written before the column existed, from
 * their automation, in bounded keyset batches. One runner at a time (a lease in the rollout
 * row), and a batch commits together with the cursor under the runner's token, so a runner
 * whose lease was taken over loses its batch instead of racing the new one. Idempotent and
 * killable at any point; never overwrites a workspace that is already set.
 */
export const adsLeadBackfillRepository = {
  isDone: async (client: DatabaseClient = db): Promise<boolean> =>
    await rolloutBackfillDone(client),

  /** The rows still without a workspace, counted up to `REMAINING_COUNT_CAP`; the metric of the job. */
  async countRemaining(client: DatabaseClient = db): Promise<number> {
    const result = await client.execute<{ remaining: string }>(sql`
      SELECT count(*)::text AS "remaining" FROM (
        SELECT 1 FROM "FacebookLeadAdsLead" WHERE "workspaceId" IS NULL LIMIT ${REMAINING_COUNT_CAP}
      ) AS capped
    `)
    return Number(result.rows[0]?.remaining ?? 0)
  },

  /**
   * Takes (or renews) the lease. Returns false when another runner holds it or the backfill
   * is done. A runner that already holds the lease with its own token renews it.
   */
  async acquireLease(input: {
    token: string
    leaseMilliseconds: number
  }): Promise<boolean> {
    const result = await db.execute<Record<string, unknown>>(sql`
      UPDATE "AdsLeadRollout"
      SET "backfillToken" = ${input.token},
          "backfillLeaseUntil" = now() + ${input.leaseMilliseconds} * interval '1 millisecond',
          "updatedAt" = now()
      WHERE "id" = 1
        AND "backfillDoneAt" IS NULL
        AND ("backfillLeaseUntil" IS NULL
          OR "backfillLeaseUntil" < now()
          OR "backfillToken" = ${input.token})
    `)
    return (result.rowCount ?? 0) === 1
  },

  /** Lets the next runner start at once instead of waiting for the lease to expire. */
  async releaseLease(token: string): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadRollout"
      SET "backfillLeaseUntil" = NULL, "updatedAt" = now()
      WHERE "id" = 1 AND "backfillToken" = ${token}
    `)
  },

  /**
   * One batch: fill up to `batchSize` rows after the cursor, move the cursor, all in one
   * transaction fenced by the runner's token (a lost lease rolls the batch back).
   */
  async runBatch(input: {
    token: string
    batchSize: number
    leaseMilliseconds: number
  }): Promise<BatchOutcome> {
    return await db.transaction(async (tx) => {
      await tx.execute<Record<string, unknown>>(
        sql`SELECT set_config('lock_timeout', ${BATCH_LOCK_TIMEOUT}, true), set_config('statement_timeout', ${BATCH_STATEMENT_TIMEOUT}, true)`,
      )
      const cursorRow = await tx.execute<{ cursor: string | null }>(sql`
        SELECT "backfillCursor"::text AS "cursor" FROM "AdsLeadRollout"
        WHERE "id" = 1 AND "backfillToken" = ${input.token} AND "backfillDoneAt" IS NULL
      `)
      if (cursorRow.rows.length === 0) {
        return { kind: "lostLease" } as const
      }
      const cursor = cursorRow.rows[0]?.cursor ?? null

      // SKIP LOCKED: a row a writer holds is left for the next sweep, never waited for.
      const filled = await tx.execute<{ id: string; filled: boolean }>(sql`
        WITH batch AS (
          SELECT "id" FROM "FacebookLeadAdsLead"
          WHERE "workspaceId" IS NULL
            AND (${cursor}::bigint IS NULL OR "id" > ${cursor}::bigint)
          ORDER BY "id"
          LIMIT ${input.batchSize}
          FOR UPDATE SKIP LOCKED
        ), updated AS (
          UPDATE "FacebookLeadAdsLead" AS lead
          SET "workspaceId" = automation."workspaceId"
          FROM batch, "FacebookLeadAdsAutomation" AS automation
          WHERE lead."id" = batch."id"
            AND automation."id" = lead."automationId"
            AND lead."workspaceId" IS NULL
          RETURNING lead."id"
        )
        SELECT batch."id"::text AS "id", (updated."id" IS NOT NULL) AS "filled"
        FROM batch LEFT JOIN updated ON updated."id" = batch."id"
      `)

      if (filled.rows.length > 0) {
        const lastId = filled.rows.at(-1)?.id as string
        const advanced = await tx.execute<Record<string, unknown>>(sql`
          UPDATE "AdsLeadRollout"
          SET "backfillCursor" = ${lastId}::bigint,
              "backfillLeaseUntil" = now() + ${input.leaseMilliseconds} * interval '1 millisecond',
              "updatedAt" = now()
          WHERE "id" = 1 AND "backfillToken" = ${input.token}
        `)
        if ((advanced.rowCount ?? 0) !== 1) {
          throw new Error("ads lead backfill lease lost")
        }
        return {
          kind: "filled",
          filled: filled.rows.filter((row) => row.filled).length,
        } as const
      }

      // Nothing after the cursor. Done only if no row is left anywhere; otherwise rows were
      // skipped (locked or unmatched) and the next sweep starts from the beginning.
      const left = await tx.execute<Record<string, unknown>>(sql`
        SELECT 1 FROM "FacebookLeadAdsLead" WHERE "workspaceId" IS NULL LIMIT 1
      `)
      const finished = left.rows.length === 0
      const closed = await tx.execute<Record<string, unknown>>(sql`
        UPDATE "AdsLeadRollout"
        SET "backfillCursor" = NULL,
            "backfillDoneAt" = CASE WHEN ${finished} THEN now() ELSE "backfillDoneAt" END,
            "updatedAt" = now()
        WHERE "id" = 1 AND "backfillToken" = ${input.token}
      `)
      if ((closed.rowCount ?? 0) !== 1) {
        throw new Error("ads lead backfill lease lost")
      }
      return finished
        ? ({ kind: "done" } as const)
        : ({ kind: "restarted" } as const)
    })
  },
}

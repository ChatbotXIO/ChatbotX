import { type DatabaseClient, db, sql } from "../../client"
import { adsLeadErasureRepository } from "./erasure"

const BATCH_LOCK_TIMEOUT = "2s"
const BATCH_STATEMENT_TIMEOUT = "10s"

type IdentityKey = {
  workspaceId: string
  network: string
  leadgenId: string
  contactId: string
}

const bigintArray = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::bigint[]`

/**
 * Background repairs of the lead identity table. Both are idempotent, bounded per batch and
 * resumable from the start of the table: whatever one run finished stays finished.
 */
export const adsLeadMaintenanceRepository = {
  async isIdentityBackfillDone(client: DatabaseClient = db): Promise<boolean> {
    const result = await client.execute<{ done: boolean }>(
      sql`SELECT "identityBackfillDoneAt" IS NOT NULL AS "done" FROM "AdsLeadRollout" WHERE "id" = 1`,
    )
    return result.rows[0]?.done === true
  },

  async markIdentityBackfillDone(): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadRollout"
      SET "identityBackfillDoneAt" = COALESCE("identityBackfillDoneAt", now()), "updatedAt" = now()
      WHERE "id" = 1
    `)
  },

  /**
   * Gives every lead row linked to a contact its identity row, walking by lead id after
   * `cursor`. A row's workspace is its own or its automation's. Returns where the batch
   * ended and how many rows were scanned and newly recorded.
   */
  async backfillIdentitiesBatch(input: {
    cursor: string | null
    batchSize: number
  }): Promise<{ lastId: string | null; scanned: number; inserted: number }> {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${BATCH_LOCK_TIMEOUT}, true), set_config('statement_timeout', ${BATCH_STATEMENT_TIMEOUT}, true)`,
      )
      const result = await tx.execute<{
        lastId: string | null
        scanned: number
        inserted: number
      }>(sql`
        WITH batch AS (
          SELECT lead."id", COALESCE(lead."workspaceId", automation."workspaceId") AS "workspaceId",
            lead."network", lead."leadgenId", lead."contactId"
          FROM "FacebookLeadAdsLead" AS lead
          LEFT JOIN "FacebookLeadAdsAutomation" AS automation ON automation."id" = lead."automationId"
          WHERE lead."contactId" IS NOT NULL
            AND (${input.cursor}::bigint IS NULL OR lead."id" > ${input.cursor}::bigint)
          ORDER BY lead."id"
          LIMIT ${input.batchSize}
        ), inserted AS (
          INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
          SELECT DISTINCT batch."workspaceId", batch."network", batch."leadgenId", batch."contactId"
          FROM batch WHERE batch."workspaceId" IS NOT NULL
          ON CONFLICT DO NOTHING
          RETURNING 1
        )
        SELECT (SELECT max("id") FROM batch)::text AS "lastId",
          (SELECT count(*) FROM batch)::int AS "scanned",
          (SELECT count(*) FROM inserted)::int AS "inserted"
      `)
      const row = result.rows[0]
      return {
        lastId: row?.lastId ?? null,
        scanned: Number(row?.scanned ?? 0),
        inserted: Number(row?.inserted ?? 0),
      }
    })
  },

  /**
   * Looks at one key-ordered slice of the identity table after `cursor` and, for the
   * identities whose contact no longer exists, writes the tombstone, scrubs every lead row
   * with that identity and drops the identity rows (the erasure of a deleted contact that
   * the deletion hook missed). Never deletes a contact. Returns the end of the slice.
   */
  async reconcileErasuresBatch(input: {
    cursor: IdentityKey | null
    batchSize: number
  }): Promise<{
    last: IdentityKey | null
    scanned: number
    erasedContacts: number
  }> {
    const after = input.cursor
    const slice = await db.execute<IdentityKey & { orphan: boolean }>(sql`
      WITH slice AS (
        SELECT identity."workspaceId"::text AS "workspaceId", identity."network", identity."leadgenId", identity."contactId"::text AS "contactId"
        FROM "AdsLeadIdentity" AS identity
        ${
          after
            ? sql`WHERE (identity."workspaceId", identity."network", identity."leadgenId", identity."contactId") > (${after.workspaceId}::bigint, ${after.network}, ${after.leadgenId}, ${after.contactId}::bigint)`
            : sql``
        }
        ORDER BY identity."workspaceId", identity."network", identity."leadgenId", identity."contactId"
        LIMIT ${input.batchSize}
      )
      SELECT slice.*,
        NOT EXISTS (SELECT 1 FROM "Contact" WHERE "id" = slice."contactId"::bigint) AS "orphan"
      FROM slice
      ORDER BY slice."workspaceId"::bigint, slice."network", slice."leadgenId", slice."contactId"::bigint
    `)
    const rows = slice.rows
    const last = rows.at(-1) ?? null
    const orphansByWorkspace = new Map<string, Set<string>>()
    for (const row of rows) {
      if (row.orphan) {
        const contactIds =
          orphansByWorkspace.get(row.workspaceId) ?? new Set<string>()
        contactIds.add(row.contactId)
        orphansByWorkspace.set(row.workspaceId, contactIds)
      }
    }
    let erasedContacts = 0
    for (const [workspaceId, contactIds] of orphansByWorkspace) {
      erasedContacts += await db.transaction(async (tx) => {
        // Checked again inside the transaction: only a contact that is still gone is erased.
        const stillGone = await tx.execute<{ id: string }>(sql`
          SELECT ids.id::text AS "id" FROM unnest(${bigintArray([...contactIds])}) AS ids(id)
          WHERE NOT EXISTS (SELECT 1 FROM "Contact" WHERE "id" = ids.id)
        `)
        const gone = stillGone.rows.map((row) => row.id)
        await adsLeadErasureRepository.eraseForContacts(
          { workspaceId, contactIds: gone },
          tx,
        )
        return gone.length
      })
    }
    return {
      last: last && {
        workspaceId: last.workspaceId,
        network: last.network,
        leadgenId: last.leadgenId,
        contactId: last.contactId,
      },
      scanned: rows.length,
      erasedContacts,
    }
  },
}

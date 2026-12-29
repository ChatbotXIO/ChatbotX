// @vitest-environment node

/**
 * The four lead-engine migrations (`ads_leads_columns`, `_tables`, `_trigger`, `_indexes`)
 * through the real runner (`scripts/run-migrations.mjs`) in a THROWAWAY database (never the dev
 * database): on an empty and on a seeded table, twice, after an INVALID index, under lock
 * contention, and resumed after an interruption at every boundary (with
 * `DATABASE_MIGRATIONS_SEQUENTIAL=false`, which the runner must ignore for the unwrapped
 * index file). "Interrupted" is reproduced by undoing the effects of the later migrations and
 * forgetting their ledger rows, which is the state a crash leaves.
 *
 * Needs a SUPERUSER role that may `CREATE DATABASE`; skipped otherwise. Run with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { execFile } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { realDatabaseUrl } from "./database-url"
import { throwawayDatabaseName } from "./throwaway-database"

const execFileAsync = promisify(execFile)
const databaseUrl = realDatabaseUrl()
const packageRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
)
const MIGRATE_TIMEOUT_MS = 180_000
const scratchDatabaseName = throwawayDatabaseName("migrations")

const MANIFEST = [
  "ads_leads_columns",
  "ads_leads_tables",
  "ads_leads_trigger",
  "ads_leads_indexes",
] as const

const NEW_TABLES = [
  "AdsLeadStatusChange",
  "AdsLeadRequest",
  "AdsLeadMappingOp",
  "AdsLeadEvent",
  "AdsLeadSyncState",
  "AdsLeadTestIntent",
  "AdsLeadExport",
  "AdsLeadIdentity",
  "AdsLeadErasure",
  "AdsLeadRollout",
  "AdsLeadRolloutNode",
]

const LEAD_INDEXES = [
  "FacebookLeadAdsLead_identity_key",
  "FacebookLeadAdsLead_conversation_open_key",
  "FacebookLeadAdsLead_workspace_submitted_idx",
  "FacebookLeadAdsLead_workspace_status_idx",
  "FacebookLeadAdsLead_scan_idx",
  "FacebookLeadAdsLead_workspace_null_idx",
]

const NEW_COLUMNS = [
  "workspaceId",
  "network",
  "source",
  "state",
  "engineProtocol",
  "legacyDoneAt",
  "legacySupersededAt",
  "legacyHeartbeatAt",
  "matchedAutomationId",
  "submittedAt",
  "receivedAt",
  "answers",
  "status",
  "value",
  "currency",
  "version",
  "isTest",
  "testStatus",
  "recovered",
  "erasedAt",
  "processingToken",
  "processingLeaseUntil",
  "nextAttemptAt",
  "attempts",
  "failureClass",
  "failureReason",
  "steps",
  "mappingVersion",
  "consent",
  "duplicateOf",
  "route",
  "conversationRef",
  "touchKey",
  "occurrence",
  "closedAt",
]

const urlForDatabase = (name: string): string => {
  const url = new URL(databaseUrl as string)
  url.pathname = `/${name}`
  return url.toString()
}

describe.skipIf(!databaseUrl)("ads lead migrations", () => {
  let admin: Client
  let client: Client
  let canRun = false

  const runMigrations = async (): Promise<void> => {
    await execFileAsync(
      process.execPath,
      [path.join(packageRoot, "scripts", "run-migrations.mjs")],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          DATABASE_MIGRATIONS_SEQUENTIAL: "false",
          DATABASE_URL: urlForDatabase(scratchDatabaseName),
        },
      },
    )
  }

  const count = async (text: string, values: unknown[] = []) =>
    Number((await client.query<{ n: string }>(text, values)).rows[0]?.n)

  const forgetLedger = (...names: string[]) =>
    client.query(
      `DELETE FROM drizzle."__drizzle_migrations" WHERE ${names.map((_, index) => `name LIKE $${index + 1}`).join(" OR ")}`,
      names.map((name) => `%_${name}`),
    )

  /** Undoes the effects of the manifest's migrations after the first `appliedCount`, and forgets them. */
  const interruptAfter = async (appliedCount: number): Promise<void> => {
    if (appliedCount < 4) {
      for (const index of LEAD_INDEXES) {
        await client.query(`DROP INDEX IF EXISTS "${index}"`)
      }
    }
    if (appliedCount < 3) {
      await client.query(
        `DROP TRIGGER IF EXISTS "FacebookLeadAdsLead_1_guard" ON "FacebookLeadAdsLead"`,
      )
      await client.query(
        `DROP TRIGGER IF EXISTS "FacebookLeadAdsLead_2_capture_identities" ON "FacebookLeadAdsLead"`,
      )
      await client.query("DROP FUNCTION IF EXISTS public.ads_lead_guard()")
      await client.query(
        "DROP FUNCTION IF EXISTS public.ads_lead_identity_lock_key(text, text)",
      )
      await client.query(
        "DROP FUNCTION IF EXISTS public.ads_lead_capture_identities()",
      )
    }
    if (appliedCount < 2) {
      for (const table of NEW_TABLES) {
        await client.query(`DROP TABLE IF EXISTS "${table}" CASCADE`)
      }
    }
    if (appliedCount < 1) {
      await client.query(
        `ALTER TABLE "FacebookLeadAdsLead" DROP CONSTRAINT IF EXISTS "FacebookLeadAdsLead_conversation_parts_check"`,
      )
      await client.query(
        `ALTER TABLE "FacebookLeadAdsLead" ${NEW_COLUMNS.map((column) => `DROP COLUMN IF EXISTS "${column}"`).join(", ")}`,
      )
    }
    await forgetLedger(...MANIFEST.slice(appliedCount))
  }

  const assertManifestApplied = async (): Promise<void> => {
    expect(
      await count(
        `SELECT count(*)::text AS n FROM information_schema.columns WHERE table_name = 'FacebookLeadAdsLead' AND column_name = ANY($1)`,
        [NEW_COLUMNS],
      ),
    ).toBe(NEW_COLUMNS.length)
    expect(
      await count(
        `SELECT count(*)::text AS n FROM pg_class WHERE relname = ANY($1) AND relkind = 'r'`,
        [NEW_TABLES],
      ),
    ).toBe(NEW_TABLES.length)
    expect(
      await count(
        `SELECT count(*)::text AS n FROM pg_trigger WHERE tgname LIKE 'FacebookLeadAdsLead\\_%' AND NOT tgisinternal`,
      ),
    ).toBe(2)
    expect(
      await count(
        "SELECT count(*)::text AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = ANY($1) AND i.indisvalid",
        [LEAD_INDEXES],
      ),
    ).toBe(LEAD_INDEXES.length)
    expect(
      await count(`SELECT count(*)::text AS n FROM "AdsLeadRollout"`),
    ).toBe(1)
  }

  const seedHistory = async (): Promise<void> => {
    await client.query("SET session_replication_role = replica")
    await client.query(
      `INSERT INTO "FacebookLeadAdsAutomation" (id, name, "workspaceId", "pageId", "formId")
       VALUES (9001, 'one', 1, 'p', 'f1'), (9002, 'two', 1, 'p', 'f2')`,
    )
    await client.query(
      `INSERT INTO "FacebookLeadAdsLead" (id, "automationId", "leadgenId", "contactId")
       VALUES (9101, 9001, 'shared-lead', 55), (9102, 9002, 'shared-lead', 56), (9103, 9001, 'other', NULL)`,
    )
    await client.query("SET session_replication_role = origin")
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: databaseUrl as string })
    await admin.connect()
    const { rows } = await admin.query<{ rolsuper: boolean }>(
      "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
    )
    canRun = rows[0]?.rolsuper === true
    if (!canRun) {
      return
    }
    await admin.query(`CREATE DATABASE "${scratchDatabaseName}"`)
    await runMigrations()
    client = new Client({
      connectionString: urlForDatabase(scratchDatabaseName),
    })
    await client.connect()
  }, MIGRATE_TIMEOUT_MS)

  afterAll(async () => {
    await client?.end()
    await admin?.query(
      `DROP DATABASE IF EXISTS "${scratchDatabaseName}" WITH (FORCE)`,
    )
    await admin?.end()
  })

  test(
    "applies on an empty table",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await interruptAfter(0)
      await runMigrations()
      await assertManifestApplied()
    },
    MIGRATE_TIMEOUT_MS,
  )

  test(
    "applies over history, keeping every row and giving it the legacy defaults",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await interruptAfter(0)
      await client.query(`DELETE FROM "FacebookLeadAdsLead"`)
      await client.query(
        `DELETE FROM "FacebookLeadAdsAutomation" WHERE id IN (9001, 9002)`,
      )
      // The columns are gone: seed rows in the shape history has.
      await seedHistory()

      await runMigrations()
      await assertManifestApplied()

      const rows = (
        await client.query(
          `SELECT id::text, "leadgenId", "workspaceId", network, source, state, status, version, "engineProtocol"
         FROM "FacebookLeadAdsLead" WHERE id IN (9101, 9102, 9103) ORDER BY id`,
        )
      ).rows
      expect(rows).toEqual([
        expect.objectContaining({
          id: "9101",
          leadgenId: "shared-lead",
          workspaceId: null,
          network: "meta",
          source: "form",
          state: "legacy",
          status: "new",
          version: 0,
          engineProtocol: null,
        }),
        expect.objectContaining({
          id: "9102",
          leadgenId: "shared-lead",
          state: "legacy",
        }),
        expect.objectContaining({
          id: "9103",
          leadgenId: "other",
          state: "legacy",
        }),
      ])
      // Both rows sharing a lead id keep living: the identity index excludes legacy rows.
      expect(
        await count(
          `SELECT count(*)::text AS n FROM "FacebookLeadAdsLead" WHERE "leadgenId" = 'shared-lead'`,
        ),
      ).toBe(2)
    },
    MIGRATE_TIMEOUT_MS,
  )

  test(
    "running the whole manifest again changes nothing and keeps the rollout row as it is",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await client.query(
        `UPDATE "AdsLeadRollout" SET "hold" = true, "holdReason" = 'kept' WHERE id = 1`,
      )
      await forgetLedger(...MANIFEST)

      await runMigrations()

      await assertManifestApplied()
      expect(
        (
          await client.query(
            `SELECT "hold", "holdReason" FROM "AdsLeadRollout"`,
          )
        ).rows,
      ).toEqual([{ hold: true, holdReason: "kept" }])
      await client.query(
        `UPDATE "AdsLeadRollout" SET "hold" = false, "holdReason" = NULL WHERE id = 1`,
      )
    },
    MIGRATE_TIMEOUT_MS,
  )

  test(
    "rebuilds an index a failed build left INVALID and keeps a valid one",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await client.query(
        `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"FacebookLeadAdsLead_identity_key"'::regclass`,
      )
      const validBefore = (
        await client.query<{ oid: string }>(
          `SELECT '"FacebookLeadAdsLead_scan_idx"'::regclass::oid::text AS oid`,
        )
      ).rows[0]?.oid
      await forgetLedger("ads_leads_indexes")

      await runMigrations()

      await assertManifestApplied()
      expect(
        (
          await client.query<{ oid: string }>(
            `SELECT '"FacebookLeadAdsLead_scan_idx"'::regclass::oid::text AS oid`,
          )
        ).rows[0]?.oid,
      ).toBe(validBefore)
    },
    MIGRATE_TIMEOUT_MS,
  )

  test(
    "cleaning up an invalid index gives up quickly behind a long reader instead of queueing, and succeeds once the reader is gone",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await client.query(
        `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"FacebookLeadAdsLead_scan_idx"'::regclass`,
      )
      await forgetLedger("ads_leads_indexes")
      const reader = new Client({
        connectionString: urlForDatabase(scratchDatabaseName),
      })
      await reader.connect()
      try {
        await reader.query("BEGIN")
        await reader.query(`SELECT count(*) FROM "FacebookLeadAdsLead"`)
        const startedAt = Date.now()

        await expect(runMigrations()).rejects.toThrow()

        expect(Date.now() - startedAt).toBeLessThan(MIGRATE_TIMEOUT_MS / 2)
      } finally {
        await reader.query("ROLLBACK")
        await reader.end()
      }
      await runMigrations()
      await assertManifestApplied()
    },
    MIGRATE_TIMEOUT_MS,
  )

  for (const appliedCount of [0, 1, 2, 3]) {
    test(
      `resumes after an interruption once ${appliedCount} of 4 migrations were applied`,
      async (ctx) => {
        if (!canRun) {
          ctx.skip()
        }
        await interruptAfter(appliedCount)
        await runMigrations()
        await assertManifestApplied()
      },
      MIGRATE_TIMEOUT_MS,
    )
  }

  test(
    "resumes when the index exists but its ledger row was never written",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await forgetLedger("ads_leads_indexes")
      await runMigrations()
      await assertManifestApplied()
    },
    MIGRATE_TIMEOUT_MS,
  )

  test(
    "the column migration waits for a lock only briefly and then fails, and succeeds once the lock is gone",
    async (ctx) => {
      if (!canRun) {
        ctx.skip()
      }
      await interruptAfter(0)
      const holder = new Client({
        connectionString: urlForDatabase(scratchDatabaseName),
      })
      await holder.connect()
      try {
        await holder.query("BEGIN")
        await holder.query(
          `LOCK TABLE "FacebookLeadAdsLead" IN ACCESS SHARE MODE`,
        )
        await expect(runMigrations()).rejects.toThrow()
        expect(
          await count(
            `SELECT count(*)::text AS n FROM information_schema.columns WHERE table_name = 'FacebookLeadAdsLead' AND column_name = 'workspaceId'`,
          ),
        ).toBe(0)
      } finally {
        await holder.query("ROLLBACK")
        await holder.end()
      }
      await runMigrations()
      await assertManifestApplied()
    },
    MIGRATE_TIMEOUT_MS,
  )
})

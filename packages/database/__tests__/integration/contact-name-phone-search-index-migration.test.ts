// @vitest-environment node

/**
 * Migration `contact_name_phone_search_index` replays on a scratch database
 * next to `DATABASE_URL` (the configured database is never touched): a first
 * run, a rerun, the recovery from an INVALID leftover of a failed concurrent
 * build, and the guard that keeps the old index when the new one is unusable.
 * The statements run one by one outside a transaction, as the runner does.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createId } from "@chatbotx.io/utils"
import { Pool } from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const OLD_INDEX = "Contact_search_trgm_idx"
const NEW_INDEX = "Contact_name_phone_trgm_idx"
const STATEMENT_BREAKPOINT = "--> statement-breakpoint"
const VERIFY_STATEMENT = 2
const DIVISION_BY_ZERO = /division by zero/
const MISSING_OR_INVALID = /missing or invalid/

const statements = readFileSync(
  join(
    import.meta.dirname,
    "../../drizzle/20261221181529_contact_name_phone_search_index/migration.sql",
  ),
  "utf8",
)
  .split(STATEMENT_BREAKPOINT)
  .map((statement) => statement.trim())
  .filter(Boolean)

describe.skipIf(!databaseUrl)(
  "contact name/phone search index migration",
  () => {
    const name = `cnp_${createId().slice(-8)}`
    let admin: Pool
    let pool: Pool

    const runMigration = async (): Promise<void> => {
      for (const statement of statements) {
        await pool.query(statement)
      }
    }

    const indexState = async (
      indexName: string,
    ): Promise<{ oid: string; valid: boolean } | null> => {
      const result = await pool.query<{ oid: string; valid: boolean }>(
        `SELECT c.oid::text AS oid, i.indisvalid AS valid
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname = $1`,
        [indexName],
      )
      return result.rows[0] ?? null
    }

    beforeAll(async () => {
      admin = new Pool({ connectionString: databaseUrl as string })
      await admin.query(`CREATE DATABASE "${name}"`)
      const url = new URL(databaseUrl as string)
      url.pathname = `/${name}`
      pool = new Pool({ connectionString: url.toString() })
      await pool.query(`
      CREATE EXTENSION pg_trgm;
      CREATE EXTENSION unaccent;
      CREATE FUNCTION public.contact_search_fold(text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
        AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;
      CREATE TABLE "Contact" (
        id bigserial PRIMARY KEY, "firstName" text, "lastName" text,
        "displayName" text, "phoneNumber" text);
      INSERT INTO "Contact" ("firstName", "lastName", "displayName", "phoneNumber")
        SELECT 'First' || n, 'Last' || n, 'Display ' || n, '0900' || n
        FROM generate_series(1, 200) AS n;
    `)
    })

    beforeEach(async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${NEW_INDEX}"; DROP INDEX IF EXISTS "${OLD_INDEX}"`,
      )
      await pool.query(
        `CREATE INDEX "${OLD_INDEX}" ON "Contact" USING gin (
         contact_search_fold("firstName") gin_trgm_ops,
         contact_search_fold("lastName") gin_trgm_ops,
         regexp_replace("phoneNumber", '[^0-9]', '', 'g') gin_trgm_ops)`,
      )
    })

    afterAll(async () => {
      await pool?.end()
      await admin?.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await admin?.end()
    })

    test("builds the new index, verifies it, then drops the old one", async () => {
      await runMigration()

      expect((await indexState(NEW_INDEX))?.valid).toBe(true)
      expect(await indexState(OLD_INDEX)).toBeNull()
    })

    test("the new index covers displayName", async () => {
      await runMigration()

      const result = await pool.query<{ definition: string }>(
        `SELECT pg_get_indexdef(indexrelid) AS definition FROM pg_index
       WHERE indexrelid = $1::regclass`,
        [`"${NEW_INDEX}"`],
      )
      expect(result.rows[0]?.definition).toContain('"displayName"')
    })

    test("a rerun keeps the valid index (no rebuild) and ends the same", async () => {
      await runMigration()
      const first = await indexState(NEW_INDEX)

      await runMigration()

      expect(await indexState(NEW_INDEX)).toEqual(first)
      expect(await indexState(OLD_INDEX)).toBeNull()
    })

    test("recovers from an INVALID leftover of a failed concurrent build", async () => {
      // A build that fails part-way leaves an invalid index under the same name.
      await expect(
        pool.query(
          `CREATE INDEX CONCURRENTLY "${NEW_INDEX}" ON "Contact" ((1 / (id - id)))`,
        ),
      ).rejects.toThrow(DIVISION_BY_ZERO)
      expect((await indexState(NEW_INDEX))?.valid).toBe(false)

      await runMigration()

      expect((await indexState(NEW_INDEX))?.valid).toBe(true)
      expect(await indexState(OLD_INDEX)).toBeNull()
    })

    test("keeps the old index when the new one is invalid", async () => {
      await expect(
        pool.query(
          `CREATE INDEX CONCURRENTLY "${NEW_INDEX}" ON "Contact" ((1 / (id - id)))`,
        ),
      ).rejects.toThrow(DIVISION_BY_ZERO)

      await expect(
        pool.query(statements[VERIFY_STATEMENT] ?? ""),
      ).rejects.toThrow(MISSING_OR_INVALID)
      expect(await indexState(OLD_INDEX)).not.toBeNull()
    })
  },
)

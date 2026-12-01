import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const MIGRATION_PATH = join(
  import.meta.dirname,
  "../drizzle/20261129135955_inbox_meta_capi_signal/migration.sql",
)

const LOCK_TIMEOUT_HEADER_PATTERN = /^SET lock_timeout = '5s';$/

const rawMigration = readFileSync(MIGRATION_PATH, "utf8")
// The header comments name the statements they describe; assert on the SQL only.
const migration = rawMigration.replace(/^--(?!>)[^\n]*\n/gm, "")
const statements = migration
  .split("--> statement-breakpoint")
  .map((statement) => statement.trim())

const indexNames = [
  ...migration.matchAll(
    /CREATE INDEX CONCURRENTLY IF NOT EXISTS "([^"]+)" ON "MetaCapiEvent"/g,
  ),
].map((match) => match[1])
const addedConstraints = [
  ...migration.matchAll(/ADD CONSTRAINT "([^"]+)"[^;]*? NOT VALID;/g),
].map((match) => match[1])

describe("MetaCapiEvent inbox signal migration shape", () => {
  test("creates the four expected indexes", () => {
    expect(indexNames).toEqual([
      "MetaCapiEvent_createdById_idx",
      "MetaCapiEvent_conversationId_idx",
      "MetaCapiEvent_sending_claimedAt_idx",
      "MetaCapiEvent_pending_updatedAt_idx",
    ])
  })

  test.each(
    indexNames,
  )("%s is preceded by its invalid-index cleanup guard", (name) => {
    const createAt = statements.findIndex((statement) =>
      statement.startsWith(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}"`),
    )
    expect(createAt).toBeGreaterThan(0)
    const guard = statements[createAt - 1]
    expect(guard).toContain(`to_regclass('"${name}"')`)
    expect(guard).toContain("NOT indisvalid")
    expect(guard).toContain(`DROP INDEX "${name}"`)
  })

  test("adds every foreign key and check NOT VALID, then validates it", () => {
    expect(addedConstraints).toEqual([
      "MetaCapiEvent_createdById_User_id_fkey",
      "MetaCapiEvent_conversationId_Conversation_id_fkey",
      "MetaCapiEvent_source_check",
      "MetaCapiEvent_capiStatus_check",
      "MetaCapiEvent_sending_requires_claim_check",
    ])
    for (const name of addedConstraints) {
      const addAt = statements.findIndex((statement) =>
        statement.includes(`ADD CONSTRAINT "${name}"`),
      )
      expect(addAt).toBeGreaterThan(-1)
      expect(statements[addAt]).toContain(`conname = '${name}'`)
      expect(statements[addAt + 1]).toBe(
        `ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "${name}";`,
      )
    }
  })

  test("every ADD COLUMN is re-runnable", () => {
    const columns = statements.filter((statement) =>
      statement.includes("ADD COLUMN"),
    )
    expect(columns).toHaveLength(7)
    for (const statement of columns) {
      expect(statement).toContain("ADD COLUMN IF NOT EXISTS")
    }
  })

  test("adds the optional orderId column", () => {
    expect(statements).toContain(
      'ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "orderId" text;',
    )
  })

  test("indexes the two sweep queries with one partial index each", () => {
    expect(migration).toContain(
      `ON "MetaCapiEvent" ("claimedAt") WHERE "capiStatus" = 'sending';`,
    )
    expect(migration).toContain(
      `ON "MetaCapiEvent" ("updatedAt") WHERE "capiStatus" = 'pending';`,
    )
  })

  test("never drops a constraint or an index (all of them are new)", () => {
    expect(migration).not.toContain("DROP CONSTRAINT")
    expect(migration).not.toContain("DROP INDEX CONCURRENTLY")
  })

  test("no CREATE INDEX CONCURRENTLY runs while a session lock_timeout is set", () => {
    let sessionTimeoutSet = false
    let builds = 0
    for (const statement of statements) {
      const body = statement
      if (body === "SET lock_timeout = '5s';") {
        sessionTimeoutSet = true
      }
      if (body === "RESET lock_timeout;") {
        sessionTimeoutSet = false
      }
      if (body.startsWith("CREATE INDEX CONCURRENTLY")) {
        builds += 1
        expect(sessionTimeoutSet).toBe(false)
      }
    }
    expect(builds).toBe(4)
    expect(sessionTimeoutSet).toBe(false)
  })

  test("the session lock_timeout covers the ADD COLUMNs and is reset before the first index guard", () => {
    const setAt = statements.findIndex((statement) =>
      LOCK_TIMEOUT_HEADER_PATTERN.test(statement),
    )
    const resetAt = statements.indexOf("RESET lock_timeout;")
    const firstGuardAt = statements.findIndex((statement) =>
      statement.includes("NOT indisvalid"),
    )
    const lastColumnAt = statements.findLastIndex((statement) =>
      statement.includes("ADD COLUMN"),
    )
    expect(setAt).toBe(0)
    expect(resetAt).toBeGreaterThan(lastColumnAt)
    expect(resetAt).toBeLessThan(firstGuardAt)
  })

  test("every invalid-index guard and ADD CONSTRAINT block sets its own SET LOCAL lock_timeout", () => {
    const blocks = statements.filter(
      (statement) =>
        statement.includes("NOT indisvalid") ||
        statement.includes("ADD CONSTRAINT"),
    )
    expect(blocks).toHaveLength(indexNames.length + addedConstraints.length)
    for (const block of blocks) {
      expect(block).toContain("SET LOCAL lock_timeout = '5s';")
    }
  })

  test("VALIDATE CONSTRAINT runs with no lock_timeout", () => {
    const resetAt = statements.indexOf("RESET lock_timeout;")
    const validates = statements.filter((statement) =>
      statement.includes("VALIDATE CONSTRAINT"),
    )
    expect(validates).toHaveLength(addedConstraints.length)
    for (const statement of validates) {
      expect(statements.indexOf(statement)).toBeGreaterThan(resetAt)
    }
  })
})

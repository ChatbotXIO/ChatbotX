import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const ADDED_TYPE = /^ALTER TYPE "(\w+)" ADD VALUE/
const NOT_VALID_SUFFIX = /NOT VALID;$/
const TABLE_NAME = /^ALTER TABLE "(\w+)"/
const CREATED_TABLE = /^CREATE TABLE "(\w+)"/
const HYPERTABLE = "ConversionEvent"
const CONSTRAINT_NAME = /ADD CONSTRAINT "(\w+)"/
const INDEX_NAME = /INDEX CONCURRENTLY IF NOT EXISTS "(\w+)"/
const CONCURRENTLY = /\bCONCURRENTLY\b/i
const INDEX_TABLE = /^CREATE INDEX "\w+" ON "(\w+)"/
const REFERENCED_TABLE = /REFERENCES "(\w+)"/

const DRIZZLE = join(import.meta.dirname, "../drizzle")
const FOLDERS = {
  history: "20261203050120_conversion_history_and_enums",
  columns: [
    "20261203050122_conversions_integration_columns",
    "20261203050124_conversions_meta_capi_event_columns",
    "20261203050126_conversions_rule_and_import_columns",
    "20261203050128_conversions_order_columns",
    "20261203050130_conversions_workspace_columns",
  ],
  indexes: "20261203050134_conversions_indexes_and_validation",
} as const

const OCCURRENCE_FOLDER = "20261203050126_conversions_rule_and_import_columns"
const META_CAPI_EVENT_FOLDER =
  "20261203050124_conversions_meta_capi_event_columns"
const ORDER_FOLDER = "20261203050128_conversions_order_columns"
const WORKSPACE_FOLDER = "20261203050130_conversions_workspace_columns"
// The tables whose lock must never be stacked with another one of them in one transaction (the ones every
// request path touches).
const HOT_TABLES = new Set(["Order", "Workspace", "Contact"])
// The only migrations allowed to reference a hot existing table: each locks that table with no other hot
// table; the history migration's only reference is the empty hypertable's plain Workspace key, added before
// compression is enabled.
const DEDICATED_REFERENCERS: Record<string, Set<string>> = {
  Order: new Set<string>([ORDER_FOLDER]),
  Workspace: new Set<string>([WORKSPACE_FOLDER, FOLDERS.history]),
  Contact: new Set<string>([META_CAPI_EVENT_FOLDER]),
}

const statementsOf = (folder: string) =>
  readFileSync(join(DRIZZLE, folder, "migration.sql"), "utf8")
    .replace(/^--(?!>)[^\n]*\n/gm, "")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean)

const CREATE_TABLE_NAME = (statement: string) =>
  CREATED_TABLE.exec(statement)?.[1]

const history = statementsOf(FOLDERS.history)
const columns = FOLDERS.columns.map(statementsOf)
const indexes = statementsOf(FOLDERS.indexes)
// Tables the series itself creates (empty, so altering them locks nothing busy).
const createdInSeries = new Set(
  [history, ...columns]
    .flat()
    .map((statement) => CREATE_TABLE_NAME(statement))
    .filter(Boolean),
)

// The runner executes a migration unwrapped (outside a transaction) when any
// statement matches /CONCURRENTLY/i, so only the index migration may.
const runsUnwrapped = (statements: string[]) =>
  statements.some((statement) => CONCURRENTLY.test(statement))

describe("Conversions migrations", () => {
  test("only the index migration runs outside a transaction", () => {
    expect(runsUnwrapped(history)).toBe(false)
    for (const statements of columns) {
      expect(runsUnwrapped(statements)).toBe(false)
    }
    expect(runsUnwrapped(indexes)).toBe(true)
  })

  test("the added enum values are never used in the transaction that adds them", () => {
    const added = history
      .filter((statement) => statement.startsWith("ALTER TYPE"))
      .map((statement) => ADDED_TYPE.exec(statement)?.[1])
    expect(added).toHaveLength(8)
    const rest = history
      .filter((statement) => !statement.startsWith("ALTER TYPE"))
      .join("\n")
    for (const type of new Set(added)) {
      expect(rest).not.toContain(`"${type}"`)
    }
  })

  test("the history migration alters no existing table", () => {
    const created = new Set(
      history.map((statement) => CREATE_TABLE_NAME(statement)).filter(Boolean),
    )
    for (const statement of history) {
      const table = TABLE_NAME.exec(statement)?.[1]
      if (table) {
        expect(created.has(table)).toBe(true)
      }
    }
  })

  test("the history migration references no existing table but Workspace, by the empty hypertable's plain key", () => {
    const references = history.flatMap((statement) => {
      const target = REFERENCED_TABLE.exec(statement)?.[1]
      return target ? [{ target, table: TABLE_NAME.exec(statement)?.[1] }] : []
    })
    expect(references).toEqual([{ target: "Workspace", table: HYPERTABLE }])
    expect(
      history.find((statement) => statement.includes('REFERENCES "Workspace"')),
    ).not.toMatch(NOT_VALID_SUFFIX)
  })

  test("every other foreign key of a table the series creates is added valid, never NOT VALID or validated later", () => {
    const keys = [history, ...columns]
      .flat()
      .filter(
        (statement) =>
          statement.includes("FOREIGN KEY") &&
          createdInSeries.has(TABLE_NAME.exec(statement)?.[1]) &&
          TABLE_NAME.exec(statement)?.[1] !== HYPERTABLE,
      )
    expect(keys.length).toBeGreaterThan(0)
    for (const statement of keys) {
      const table = TABLE_NAME.exec(statement)?.[1]
      const name = CONSTRAINT_NAME.exec(statement)?.[1]
      expect(statement).not.toMatch(NOT_VALID_SUFFIX)
      expect(indexes).not.toContain(
        `ALTER TABLE "${table}" VALIDATE CONSTRAINT "${name}";`,
      )
    }
  })

  test("no existing-table migration builds an index of an existing table", () => {
    for (const statements of columns) {
      for (const statement of statements.filter((item) =>
        item.startsWith("CREATE INDEX"),
      )) {
        expect(createdInSeries.has(INDEX_TABLE.exec(statement)?.[1])).toBe(true)
      }
    }
  })

  test("the order-occurrence index is a plain create right after its table, not a concurrent build", () => {
    const folder = columns[FOLDERS.columns.indexOf(OCCURRENCE_FOLDER)]
    const table = folder.findIndex(
      (statement) =>
        CREATE_TABLE_NAME(statement) === "ConversionOrderOccurrence",
    )
    expect(folder[table + 1]).toBe(
      'CREATE INDEX "ConversionOrderOccurrence_orderId_idx" ON "ConversionOrderOccurrence" ("orderId");',
    )
    expect(indexes.join("\n")).not.toContain("ConversionOrderOccurrence")
  })

  test("each existing table is altered in one migration, apart from its key to Order", () => {
    const touched = columns.map(
      (statements) =>
        new Set(
          statements
            .filter((statement) => !statement.includes('REFERENCES "Order"'))
            .map((statement) => TABLE_NAME.exec(statement)?.[1])
            .filter(
              (table) => table !== undefined && !createdInSeries.has(table),
            ),
        ),
    )
    const all = touched.flatMap((tablesOfGroup) => [...tablesOfGroup])
    expect(new Set(all).size).toBe(all.length)
  })

  test("the MetaCapiEvent migration locks Contact last", () => {
    const statements = statementsOf(META_CAPI_EVENT_FOLDER)
    const firstContactKey = statements.findIndex((statement) =>
      statement.includes('REFERENCES "Contact"'),
    )
    expect(firstContactKey).toBeGreaterThan(0)
    for (const statement of statements.slice(firstContactKey)) {
      expect(statement).toContain('REFERENCES "Contact"')
    }
  })

  test("the Order migration locks the event tables before Order, and alters Order before adding its keys", () => {
    const statements = statementsOf(ORDER_FOLDER)
    expect(statements.slice(0, 2)).toEqual([
      'LOCK TABLE "AdsConversionEvent", "MetaCapiEvent" IN SHARE ROW EXCLUSIVE MODE;',
      'ALTER TABLE "Order" ADD COLUMN "silentlySyncedAt" timestamp(6) with time zone;',
    ])
    const keys = statements.slice(2)
    expect(keys.map((key) => TABLE_NAME.exec(key)?.[1])).toEqual([
      "ConversionOrderOccurrence",
      "AdsConversionEvent",
      "MetaCapiEvent",
    ])
    for (const key of keys) {
      expect(key).toContain('REFERENCES "Order"')
    }
  })

  test("the Workspace migration alters no other existing table", () => {
    const tables = new Set(
      statementsOf(WORKSPACE_FOLDER)
        .map((statement) => TABLE_NAME.exec(statement)?.[1])
        .filter((name) => name !== undefined && !createdInSeries.has(name)),
    )
    expect([...tables]).toEqual(["Workspace"])
  })

  test("a migration never alters or references more than one of Order, Workspace and Contact", () => {
    const folders = [
      FOLDERS.history,
      ...FOLDERS.columns,
      FOLDERS.indexes,
    ] as string[]
    for (const folder of folders) {
      const hot = new Set<string>()
      for (const statement of statementsOf(folder)) {
        const altered = TABLE_NAME.exec(statement)?.[1]
        const referenced = REFERENCED_TABLE.exec(statement)?.[1]
        for (const table of [altered, referenced]) {
          if (table && HOT_TABLES.has(table) && !createdInSeries.has(table)) {
            hot.add(table)
          }
        }
      }
      expect(hot.size, folder).toBeLessThanOrEqual(1)
    }
  })

  test("a foreign key to a hot Order, Workspace or Contact table lives only in that table's dedicated migration", () => {
    const folders = [
      FOLDERS.history,
      ...FOLDERS.columns,
      FOLDERS.indexes,
    ] as string[]
    for (const folder of folders) {
      for (const statement of statementsOf(folder)) {
        const referenced = REFERENCED_TABLE.exec(statement)?.[1]
        if (referenced && HOT_TABLES.has(referenced)) {
          expect(DEDICATED_REFERENCERS[referenced]?.has(folder)).toBe(true)
        }
      }
    }
  })

  test("every constraint added to an existing table is NOT VALID and validated in the last migration", () => {
    const added = columns
      .flat()
      .filter(
        (statement) =>
          statement.includes("ADD CONSTRAINT") &&
          !createdInSeries.has(TABLE_NAME.exec(statement)?.[1]),
      )
    expect(added.length).toBeGreaterThan(0)
    for (const statement of added) {
      expect(statement).toMatch(NOT_VALID_SUFFIX)
      const table = TABLE_NAME.exec(statement)?.[1]
      const name = CONSTRAINT_NAME.exec(statement)?.[1]
      expect(indexes).toContain(
        `ALTER TABLE "${table}" VALIDATE CONSTRAINT "${name}";`,
      )
    }
  })

  test("every concurrent index build is re-runnable and preceded by its invalid-index guard", () => {
    const builds = indexes.filter((statement) => statement.startsWith("CREATE"))
    expect(builds.length).toBeGreaterThan(0)
    for (const build of builds) {
      expect(build).toContain("CONCURRENTLY IF NOT EXISTS")
      const name = INDEX_NAME.exec(build)?.[1]
      const guard = indexes[indexes.indexOf(build) - 1]
      expect(guard).toContain(`to_regclass('"${name}"')`)
      expect(guard).toContain("NOT indisvalid")
      expect(guard).toContain(`DROP INDEX "${name}"`)
    }
  })

  test("the integration migration adds the stored last sent as a plain nullable column, with no backfill", () => {
    const [integrationColumns] = columns
    for (const table of [
      "IntegrationInstagram",
      "IntegrationMessenger",
      "IntegrationWhatsapp",
    ]) {
      expect(integrationColumns).toContain(
        `ALTER TABLE "${table}" ADD COLUMN "capiLastSentAt" timestamp(6) with time zone;`,
      )
    }
    expect(
      integrationColumns?.some((statement) => statement.startsWith("UPDATE")),
    ).toBe(false)
  })

  test("creates no continuous aggregate (workspace purge cannot delete from one)", () => {
    expect(history.join("\n")).not.toContain("MATERIALIZED VIEW")
  })
})

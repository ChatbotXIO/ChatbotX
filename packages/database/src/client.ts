import { parseEnvBool } from "@chatbotx.io/utils"
import {
  DrizzleQueryError,
  getTableColumns,
  type InferSelectModel,
  type SQLWrapper,
  sql,
} from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import type { PgTable } from "drizzle-orm/pg-core"
import { Pool } from "pg"
import { ModelNotfoundException } from "./errors"
import { keys } from "./keys"
import { logger } from "./logger"
import { relations } from "./relations"
import { relationsFilterToSQL, stripUndefined } from "./relations-filter"

const env = keys()

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
})

pool.on("error", (error) => {
  logger.error({ err: error }, "Unexpected idle database pool error")
})

export const db = drizzle({
  client: pool,
  relations,
  // parseEnvBool: with SKIP_ENV_CHECK=true (build scripts) this is the raw
  // string "true", which drizzle would treat as a Logger object and crash on.
  logger: parseEnvBool(env.DATABASE_DEBUG),
})

// drizzle-orm 1.0.0-rc throws "Unexpected 'undefined' in filter value" for
// any `undefined` inside a relational `where` (top level or in `with`); beta
// skipped those keys and many repositories build `where` objects with
// optional filters (`name: input.name ? … : undefined`). Strip them once on
// the shared builder prototype so every `db.query.*` and `tx.query.*`
// find keeps beta semantics. Guarded by __tests__/relational-query-undefined.test.ts.
type RelationalFind = (config?: unknown) => unknown
const relationalQueryBuilderPrototype = Object.getPrototypeOf(
  Object.values(db.query)[0],
) as { findMany: RelationalFind; findFirst: RelationalFind }
for (const method of ["findMany", "findFirst"] as const) {
  const original = relationalQueryBuilderPrototype[method]
  relationalQueryBuilderPrototype[method] = function (
    this: unknown,
    config?: unknown,
  ) {
    return original.call(
      this,
      config === undefined ? undefined : stripUndefined(config),
    )
  }
}

export * from "drizzle-orm"
export { relationsFilterToSQL } from "./relations-filter"

type RelationsFilterArg = Parameters<typeof relationsFilterToSQL>[1]
type RelationsFilterInternals = NonNullable<
  Parameters<typeof relationsFilterToSQL>[3]
>
type DrizzleRelationInternalsClient = {
  _?: { relations: RelationsFilterInternals }
}
export type Transaction = Parameters<
  Parameters<(typeof db)["transaction"]>[0]
>[0]
export type { PgTable } from "drizzle-orm/pg-core"
export type DatabaseClient = typeof db | Transaction

// Side-effect-free hypertable helpers (kept out of this module so they can be
// imported without booting the connection pool). Re-exported here so callers
// keep using the single `@chatbotx.io/database/client` entrypoint.
export {
  runWithStatementTimeout,
  type StatementTimeout,
  setLocalStatementTimeout,
  withLocalStatementTimeout,
} from "./statement-timeout"
export { liftDecompressionLimit } from "./timescale"

export const countWithRelationsFilter = <TTable extends PgTable>(props: {
  client?: DatabaseClient
  table: TTable
  tsName: string
  where: Record<string, unknown> | undefined
}): Promise<number> => {
  const { client = db, table, tsName, where } = props

  const filter = resolveRelationsFilter({
    client,
    table,
    tsName,
    where,
  })

  return filter ? client.$count(table, filter) : client.$count(table)
}

/**
 * Counts up to `cap` rows of `query` (a `SELECT … FROM …` without a limit) by
 * scanning at most `cap + 1` of them, so the cost is bounded by `cap` however
 * large the match set is. `total` never exceeds `cap`; `capped` says the real
 * count is larger.
 */
export const countQueryCapped = async (props: {
  cap: number
  client?: DatabaseClient
  query: SQLWrapper
}): Promise<{ total: number; capped: boolean; cap: number }> => {
  const { cap, client = db, query } = props
  const result = await client.execute<{ count: number }>(sql`
    SELECT COUNT(*)::int AS count
    FROM (
      (${query})
      LIMIT ${cap + 1}
    ) AS "cappedCount"
  `)
  const count = result.rows[0]?.count ?? 0

  return {
    total: Math.min(count, cap),
    capped: count > cap,
    cap,
  }
}

export const countWithRelationsFilterCapped = <TTable extends PgTable>(props: {
  cap: number
  client?: DatabaseClient
  table: TTable
  tsName: string
  where: Record<string, unknown> | undefined
}): Promise<{ total: number; capped: boolean; cap: number }> => {
  const { cap, client = db, table, tsName, where } = props
  const filter = resolveRelationsFilter({
    client,
    table,
    tsName,
    where,
  })
  const whereClause = filter ? sql`WHERE ${filter}` : sql``

  return countQueryCapped({
    cap,
    client,
    query: sql`SELECT 1 FROM ${table} ${whereClause}`,
  })
}

const resolveRelationsFilter = <TTable extends PgTable>(props: {
  client: DatabaseClient
  table: TTable
  tsName: string
  where: Record<string, unknown> | undefined
}) => {
  const { client, table, tsName, where } = props

  if (!where || Object.keys(where).length === 0) {
    return
  }

  const internalClient = client as unknown as DrizzleRelationInternalsClient
  const rootClient = db as unknown as Required<DrizzleRelationInternalsClient>
  const relationInternals =
    internalClient._?.relations ?? rootClient._.relations
  const tableRelations = relationInternals[tsName]?.relations

  if (!tableRelations) {
    throw new Error(`Relation config not found for table: ${tsName}`)
  }

  return relationsFilterToSQL(
    table,
    where as RelationsFilterArg,
    tableRelations,
    relationInternals,
  )
}

/** Columns left out of a `findOrFail` read, in drizzle's `columns` exclusion form. */
type ExcludedColumns<TTable extends PgTable> = Partial<
  Record<keyof InferSelectModel<TTable>, false>
>

export const findOrFail = async <
  TTable extends PgTable,
  TExcluded extends ExcludedColumns<TTable> = Record<never, false>,
>(props: {
  client?: DatabaseClient
  table: TTable
  where: Record<string, unknown> | undefined
  message?: string
  /**
   * Columns to leave out, as `{ column: false }` (e.g.
   * `userColumnsWithoutSecrets`); every other column is read.
   */
  columns?: TExcluded
}): Promise<Omit<InferSelectModel<TTable>, keyof TExcluded>> => {
  const { client = db, table, where, message = "Record not found" } = props
  const { columns: excluded } = props
  // Without exclusions keep the plain `select()` every other caller relies on.
  const query = excluded
    ? client.select(
        Object.fromEntries(
          Object.entries(getTableColumns(table)).filter(
            ([key]) => !(key in excluded),
          ),
        ),
      )
    : client.select()
  const result = await query
    .from(table as PgTable)
    .where(relationsFilterToSQL(table, where as RelationsFilterArg))
    .limit(1)
    .then(
      (result) =>
        result[0] as
          | Omit<InferSelectModel<TTable>, keyof TExcluded>
          | undefined,
    )

  if (!result) {
    throw new ModelNotfoundException(message)
  }

  return result
}

export const throwIfExists = async <TTable extends PgTable>(props: {
  client?: DatabaseClient
  table: TTable
  where: Record<string, unknown> | undefined
  message?: string
}): Promise<void> => {
  const {
    client = db,
    table,
    where,
    message = "Resource already exists",
  } = props

  const result = await client
    .select()
    .from(table as PgTable)
    .where(relationsFilterToSQL(table, where as RelationsFilterArg))
    .limit(1)
    .then((rows) => rows[0])

  if (result) {
    throw new Error(message)
  }
}

/**
 * A database error safe to log or record: its message and parameters carry the
 * bound values (tokens, payload data), so only the driver-level code and the
 * violated constraint's name are kept. Any other error is returned unchanged.
 */
export const toLoggableDatabaseError = (error: unknown): unknown => {
  if (!(error instanceof DrizzleQueryError)) {
    return error
  }
  const { code, constraint } = describeDatabaseError(error)
  const details = [code, constraint].filter(Boolean).join(" ")
  return new Error(`Database error${details ? ` (${details})` : ""}`)
}

export const isDatabaseError = (
  error: unknown,
): error is DrizzleQueryError & { cause: { code: string } } =>
  error instanceof DrizzleQueryError &&
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause

const isConstraintViolationError = (
  error: unknown,
  code: string,
  constraint?: string,
): boolean => {
  if (!(isDatabaseError(error) && error.cause.code === code)) {
    return false
  }

  if (constraint === undefined) {
    return true
  }

  const cause = error.cause as { constraint?: unknown }

  return cause.constraint === constraint
}

/**
 * Detects a unique-constraint violation (SQLSTATE 23505).
 *
 * Pass `constraint` to match one specific index — a table with several unique
 * indexes otherwise reports every collision the same way, and each usually
 * needs its own message.
 */
export const isUniqueViolationError = (
  error: unknown,
  constraint?: string,
): boolean => isConstraintViolationError(error, "23505", constraint)

/** Detects a statement cancelled by `statement_timeout` (SQLSTATE 57014). */
export const isStatementTimeoutError = (error: unknown): boolean =>
  isConstraintViolationError(error, "57014")

/** Detects a transaction aborted as a deadlock victim (SQLSTATE 40P01). */
export const isDeadlockError = (error: unknown): boolean =>
  isConstraintViolationError(error, "40P01")

/** Detects a lock wait that exceeded `lock_timeout` (SQLSTATE 55P03). */
export const isLockTimeoutError = (error: unknown): boolean =>
  isConstraintViolationError(error, "55P03")

/**
 * Detects a foreign-key violation (SQLSTATE 23503).
 *
 * Distinguishing this from a transient failure matters wherever the fallback
 * is lossy — dropping an attribution column and retrying is right for a row
 * whose referent was deleted, and wrong for a connection drop.
 *
 * Pass `constraint` to match one specific foreign key.
 */
export const isForeignKeyViolationError = (
  error: unknown,
  constraint?: string,
): boolean => isConstraintViolationError(error, "23503", constraint)

export type DatabaseErrorDescription = {
  code?: string
  constraint?: string
  detail?: string
  message?: string
  table?: string
}

export function describeDatabaseError(
  error: unknown,
): DatabaseErrorDescription {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") {
      break
    }

    const candidate = current as {
      cause?: unknown
      code?: unknown
      constraint?: unknown
      constraint_name?: unknown
      detail?: unknown
      message?: unknown
      table?: unknown
    }

    if (typeof candidate.code === "string") {
      return {
        code: candidate.code,
        constraint: firstStringField(
          candidate.constraint,
          candidate.constraint_name,
        ),
        detail: stringField(candidate.detail),
        message: stringField(candidate.message),
        table: stringField(candidate.table),
      }
    }

    current = candidate.cause
  }

  return {
    message: error instanceof Error ? error.message : String(error),
  }
}

function firstStringField(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string")
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

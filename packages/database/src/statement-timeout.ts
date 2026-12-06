import { type SQL, sql } from "drizzle-orm"
// Type only: erased at build time, so this module still never loads `./client`.
import type { Transaction } from "./client"

/**
 * The one capability this helper needs from `db` or a transaction. Declared
 * structurally so this module never imports `./client` (no import cycle, and
 * it stays importable without booting the connection pool).
 */
type StatementExecutor = { execute: (query: SQL) => PromiseLike<unknown> }

/**
 * A PostgreSQL duration literal accepted by `statement_timeout`. Restricting
 * the type to `<number><unit>` is what makes splicing it into the statement
 * below injection-safe: the value can only ever be numeric characters plus a
 * fixed unit, never arbitrary text.
 */
export type StatementTimeout = `${number}ms` | `${number}s`

/**
 * Runtime twin of {@link StatementTimeout}: the type is erased at runtime, so
 * a caller crossing the boundary with a cast or from JavaScript is still held
 * to a whole number plus unit before anything reaches `sql.raw`.
 */
const STATEMENT_TIMEOUT_LITERAL = /^\d+(?:ms|s)$/

/**
 * Cap how long any statement of the current transaction waits for a lock (a
 * row, a table or a `pg_advisory_xact_lock`; Postgres: "Abort any statement
 * that waits longer than the specified amount of time while attempting to
 * acquire a lock on a table, index, row, or other database object"). Unlike
 * `statement_timeout` it does not bound running time, so a transaction can
 * bracket just its lock waits with this and {@link resetLocalLockTimeout}.
 * A timeout raises SQLSTATE 55P03. Same `SET LOCAL` and transaction rules as
 * {@link setLocalStatementTimeout}.
 */
export const setLocalLockTimeout = async (
  tx: StatementExecutor,
  timeout: StatementTimeout,
): Promise<void> => {
  if (!STATEMENT_TIMEOUT_LITERAL.test(timeout)) {
    throw new RangeError(
      `lock_timeout must be a whole number of ms or s, got ${JSON.stringify(timeout)}`,
    )
  }
  await tx.execute(sql`SET LOCAL lock_timeout = ${sql.raw(`'${timeout}'`)}`)
}

/** Puts `lock_timeout` back to the server default for the rest of the transaction. */
export const resetLocalLockTimeout = async (
  tx: StatementExecutor,
): Promise<void> => {
  await tx.execute(sql`SET LOCAL lock_timeout TO DEFAULT`)
}

/**
 * Cap every statement of the current transaction at `timeout`.
 *
 * Postgres measures `statement_timeout` from the moment a command arrives at
 * the server until it completes, so it also bounds time spent waiting on a
 * row or table lock (the docs note a `lock_timeout` of the same value is
 * redundant). Use it inside a transaction that runs while an external lock
 * (e.g. `distributedLock.runExclusive`) is held, so a statement blocked in
 * Postgres cannot keep that lock alive indefinitely.
 *
 * `SET` accepts no bind parameters, hence `sql.raw` on the typed literal.
 * MUST be called inside a transaction: `SET LOCAL` scopes the change to that
 * transaction and reverts on commit or rollback, which is also what keeps it
 * safe under PgBouncer transaction pooling.
 */
export const setLocalStatementTimeout = async (
  tx: StatementExecutor,
  timeout: StatementTimeout,
): Promise<void> => {
  if (!STATEMENT_TIMEOUT_LITERAL.test(timeout)) {
    throw new RangeError(
      `statement_timeout must be a whole number of ms or s, got ${JSON.stringify(timeout)}`,
    )
  }
  await tx.execute(
    sql`SET LOCAL statement_timeout = ${sql.raw(`'${timeout}'`)}`,
  )
}

/**
 * Runs `work` under `timeout`, then puts `statement_timeout` back to the value
 * the transaction had before (a caller's own cap, not the server default).
 * Same `SET LOCAL` and transaction rules as {@link setLocalStatementTimeout};
 * typed to a transaction so passing the pool (where `SET LOCAL` is a silent
 * no-op and the restore as well) is a compile error.
 */
export const withLocalStatementTimeout = async <TResult>(
  tx: Transaction,
  timeout: StatementTimeout,
  work: () => Promise<TResult>,
): Promise<TResult> => {
  const { rows } = await tx.execute<{ value: string }>(
    sql`SELECT current_setting('statement_timeout') AS value`,
  )
  const previous = rows[0]?.value
  if (previous === undefined) {
    throw new TypeError("statement_timeout could not be read")
  }
  await setLocalStatementTimeout(tx, timeout)
  const result = await work()
  await tx.execute(
    sql`SELECT set_config('statement_timeout', ${previous}, true)`,
  )
  return result
}

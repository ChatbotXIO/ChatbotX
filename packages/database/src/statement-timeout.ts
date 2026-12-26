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

/** A {@link StatementTimeout} in milliseconds, for client-side timers. */
export const statementTimeoutToMs = (timeout: StatementTimeout): number =>
  timeout.endsWith("ms")
    ? Number.parseInt(timeout, 10)
    : Number.parseInt(timeout, 10) * 1000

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

/**
 * Cap how long the current transaction may last as a whole (PostgreSQL 17+:
 * "Terminate any session that spans longer than the specified amount of time
 * in a transaction"; production runs 18). The hard stop of a transaction
 * whose work is bounded by its own elapsed-time budget: statement and lock
 * timeouts bound each wait, this bounds their sum. Exceeding it terminates
 * the session (its transaction rolls back and the pool drops the
 * connection); the caller sees a failed transaction. Same `SET LOCAL` and transaction rules as
 * {@link setLocalStatementTimeout}.
 */
export const setLocalTransactionTimeout = async (
  tx: StatementExecutor,
  timeout: StatementTimeout,
): Promise<void> => {
  if (!STATEMENT_TIMEOUT_LITERAL.test(timeout)) {
    throw new RangeError(
      `transaction_timeout must be a whole number of ms or s, got ${JSON.stringify(timeout)}`,
    )
  }
  await tx.execute(
    sql`SET LOCAL transaction_timeout = ${sql.raw(`'${timeout}'`)}`,
  )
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

/** The transaction handle a client's `transaction` callback receives. */
type TransactionOf<Client> = Client extends {
  transaction: (work: (tx: infer Tx) => never, ...rest: never[]) => unknown
}
  ? Tx
  : never

/**
 * Runs `work` under `timeout`: in its own transaction after `SET LOCAL
 * statement_timeout`, so every statement of `work` is cancelled when it runs
 * longer (a cancelled statement throws, SQLSTATE 57014, and is never read as an
 * empty answer). Without a `timeout` it runs `work` on the client as is, with
 * no transaction and no extra round trip. For reads only: a write that must
 * commit or roll back as one opens its own transaction.
 */
export const runWithStatementTimeout = <
  Client extends { transaction: (...args: never[]) => unknown },
  Result,
>(
  client: Client,
  timeout: StatementTimeout | undefined,
  work: (executor: Client | TransactionOf<Client>) => Promise<Result>,
): Promise<Result> => {
  if (!timeout) {
    return work(client)
  }
  // The one cast: the client's own `transaction` method, typed by what its
  // callback receives (drizzle's overloads cannot be inferred generically).
  const transaction = client.transaction as unknown as (
    run: (tx: TransactionOf<Client>) => Promise<Result>,
  ) => Promise<Result>
  return transaction.call(client, async (tx) => {
    await setLocalStatementTimeout(tx as StatementExecutor, timeout)
    return await work(tx)
  })
}

import { sql } from "drizzle-orm"
import type { PoolClient } from "pg"
import { db } from "../../src/client"
import {
  createMessageShardClient,
  type MessageShardDatabaseClient,
} from "../../src/sharding/message/client"
import type {
  MessageShardConnectionManager,
  ReadableShard,
} from "../../src/sharding/message/connection-manager"
import { MessageShardRegistry } from "../../src/sharding/message/registry"
import {
  CONVERSATION_FLOOR_TRIGGER_ENABLED_SQL,
  CONVERSATION_FLOOR_TRIGGER_NAME,
  UTC_MICROS_TEXT_FORMAT,
} from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import type { SqlExecutor } from "../../src/timescale"

/**
 * What a maintenance run needs from the client it is handed: the one bound to
 * the connection that holds the maintenance lock (not a Pool).
 */
export type LockedShardClient = Pick<
  MessageShardDatabaseClient,
  "execute" | "transaction"
>

export interface MessageChunk {
  /** Compressed chunks are expensive to read in slices (each slice decompresses batches again). */
  isCompressed: boolean
  /** Exclusive upper edge. */
  rangeEnd: Date
  rangeStart: Date
}

export interface TriggerState {
  chunks: number
  chunksWithTrigger: number
  parentEnabled: boolean
  /** `xmin` of the trigger's catalog row: any ENABLE/DISABLE/DROP+CREATE rewrites it. */
  parentXmin: string | null
}

/**
 * The time ranges of the `Message` hypertable's chunks, oldest first, read from
 * the TimescaleDB catalog. Queries filter `Message` by these ranges instead of
 * naming a chunk, so no identifier is ever spliced into SQL and TimescaleDB's
 * chunk exclusion does the rest.
 */
export const listMessageChunks = async (
  client: SqlExecutor,
): Promise<MessageChunk[]> => {
  const result = await client.execute<{
    isCompressed: boolean
    rangeEnd: string
    rangeStart: string
  }>(
    sql`
      SELECT
        COALESCE(is_compressed, false) AS "isCompressed",
        to_char(range_start AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "rangeStart",
        to_char(range_end AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "rangeEnd"
      FROM timescaledb_information.chunks
      WHERE hypertable_name = 'Message'
        AND hypertable_schema = current_schema()
      ORDER BY range_start
    `,
  )
  return result.rows.map((row) => ({
    isCompressed: row.isCompressed,
    rangeEnd: new Date(row.rangeEnd),
    rangeStart: new Date(row.rangeStart),
  }))
}

export const readTriggerState = async (
  client: SqlExecutor,
): Promise<TriggerState> => {
  const result = await client.execute<{
    chunks: number
    chunksWithTrigger: number
    parentEnabled: boolean
    parentXmin: string | null
  }>(sql`
    SELECT
      (SELECT t.xmin::text FROM pg_trigger t
        WHERE t.tgrelid = '"Message"'::regclass
          AND t.tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}) AS "parentXmin",
      EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = '"Message"'::regclass
          AND tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}
          AND ${CONVERSATION_FLOOR_TRIGGER_ENABLED_SQL}
      ) AS "parentEnabled",
      (SELECT count(*)::int FROM pg_inherits i
        WHERE i.inhparent = '"Message"'::regclass) AS chunks,
      (SELECT count(*)::int FROM pg_inherits i
        JOIN pg_trigger t ON t.tgrelid = i.inhrelid
        WHERE i.inhparent = '"Message"'::regclass
          AND t.tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}
          AND ${CONVERSATION_FLOOR_TRIGGER_ENABLED_SQL}) AS "chunksWithTrigger"
  `)
  const row = result.rows[0]
  return {
    chunks: row?.chunks ?? 0,
    chunksWithTrigger: row?.chunksWithTrigger ?? 0,
    parentEnabled: row?.parentEnabled === true,
    parentXmin: row?.parentXmin ?? null,
  }
}

/**
 * Refuses to go on unless the floor trigger exists and is enabled on the
 * hypertable AND on every chunk. Without it a row inserted while the script
 * runs would have no floor, and a verification would mean nothing. Returns the
 * trigger row's `xmin`, so a caller can tell whether it changed since.
 */
export const assertFloorTriggerEnabled = async (
  client: SqlExecutor,
): Promise<string | null> => {
  const state = await readTriggerState(client)
  if (!state.parentEnabled || state.chunksWithTrigger !== state.chunks) {
    throw new Error(
      `The floor trigger ${CONVERSATION_FLOOR_TRIGGER_NAME} is not enabled on Message ` +
        `(hypertable: ${state.parentEnabled ? "enabled" : "missing or disabled"}, ` +
        `chunks with trigger: ${state.chunksWithTrigger} of ${state.chunks}). ` +
        "Run the conversation_message_floor migration first.",
    )
  }
  return state.parentXmin
}

export const readShardMeta = async (
  client: SqlExecutor,
  key: string,
): Promise<string | null> => {
  const result = await client.execute<{ value: string }>(
    sql`SELECT "value" FROM "_shard_meta" WHERE "key" = ${key}`,
  )
  return result.rows[0]?.value ?? null
}

export const writeShardMeta = async (
  client: SqlExecutor,
  key: string,
  value: string,
): Promise<void> => {
  await client.execute(sql`
    INSERT INTO "_shard_meta" ("key", "value") VALUES (${key}, ${value})
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()
  `)
}

export const deleteShardMeta = async (
  client: SqlExecutor,
  key: string,
): Promise<boolean> => {
  const result = await client.execute<Record<string, unknown>>(
    sql`DELETE FROM "_shard_meta" WHERE "key" = ${key}`,
  )
  return (result.rowCount ?? 0) > 0
}

/** Name hashed (`hashtext`) into the advisory-lock key shared by every floor maintenance run. */
export const FLOOR_MAINTENANCE_LOCK_NAME = "conversation-floor-maintenance"

/** Connections of lock holders that can be destroyed early (see `abandonLockConnection`). */
const abandonLockCallbacks = new WeakMap<object, () => void>()

const tryAcquireLock = async (connection: PoolClient): Promise<boolean> => {
  const acquired = await connection.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
    [FLOOR_MAINTENANCE_LOCK_NAME],
  )
  return acquired.rows[0]?.locked === true
}

/** `false` when the unlock did not go through (the connection must then be destroyed, which drops the lock). */
const releaseLock = async (connection: PoolClient): Promise<boolean> => {
  const released = await connection
    .query<{ unlocked: boolean }>(
      "SELECT pg_advisory_unlock(hashtext($1)) AS unlocked",
      [FLOOR_MAINTENANCE_LOCK_NAME],
    )
    .catch(() => null)
  return released?.rows[0]?.unlocked === true
}

// Between two statements an error on the connection (server restart,
// terminated backend) would be an unhandled 'error' event; the next statement
// fails on it anyway.
const ignoreIdleError = (): void => undefined

/**
 * Destroys the connection behind a `locked` client (PostgreSQL then drops its
 * lock) so its pool slot is free again. A no-op for a client that is not one.
 */
const abandonLockConnection = (locked: object): void =>
  abandonLockCallbacks.get(locked)?.()

/**
 * Runs `work` while holding a SESSION advisory lock on the target database.
 * The lock belongs to one connection, so `work` gets a client bound to that very
 * connection: every statement it runs is on the connection that holds the lock,
 * and if the connection dies the work fails with it (no separate proof that the
 * lock is still held). Fails fast when another run holds the lock. Taken by
 * verify, clear-marker and backfill so two of them never interleave:
 * clear-marker and verify decide trust, and two backfills would fight over the
 * checkpoint. Needs a DIRECT connection: behind PgBouncer in transaction pooling
 * a session lock does not stay with the connection.
 */
export const withFloorMaintenanceLock = async <T>(
  client: MessageShardDatabaseClient,
  work: (locked: LockedShardClient) => Promise<T>,
): Promise<T> => {
  const connection = await client.$client.connect()
  connection.on("error", ignoreIdleError)
  let abandoned = false
  let unlocked = false
  try {
    if (!(await tryAcquireLock(connection))) {
      throw new Error(
        "Another floor maintenance run is active on this database (verify, clear-marker, backfill or the 1970 repair); wait for it to finish.",
      )
    }
    const locked = createMessageShardClient(connection)
    abandonLockCallbacks.set(locked, () => {
      if (!abandoned) {
        abandoned = true
        connection.off("error", ignoreIdleError)
        connection.release(true)
      }
    })
    try {
      return await work(locked)
    } finally {
      if (!abandoned) {
        unlocked = await releaseLock(connection)
      }
    }
  } finally {
    if (!abandoned) {
      connection.off("error", ignoreIdleError)
      // A connection that could not unlock is destroyed, which drops the lock.
      connection.release(unlocked ? undefined : true)
    }
  }
}

export interface CompressionPauseOptions {
  /** Ends the wait for a running job early (the run then stops and re-enables the jobs). */
  abortSignal?: AbortSignal
  /**
   * Runs after a leftover recovery key was resumed and before anything is
   * paused (cheap checks that must not pause anything when they fail).
   */
  beforePause?: () => Promise<void>
  pollIntervalMs?: number
  /** Longest wait for another run to release the lock before recovery through the pool gives up (it then leaves the recovery to that run). */
  recoveryLockWaitMs?: number
  /** Longest wait for a running compression job to finish before giving up. */
  waitTimeoutMs?: number
}

/**
 * `_shard_meta` key holding (JSON array) the compression job ids a floor
 * maintenance run paused. Written BEFORE pausing, so a run killed without its
 * `finally` leaves a record, and the next run (or `--mode=resume-compression`)
 * resumes those jobs.
 */
export const COMPRESSION_PAUSED_KEY = "compressionJobsPausedByFloorMaintenance"

const DEFAULT_PAUSE_WAIT_MS = 600_000
const DEFAULT_PAUSE_POLL_MS = 2000
const DEFAULT_RECOVERY_LOCK_WAIT_MS = 3000
const RECOVERY_LOCK_POLL_MS = 100

interface CompressionJob {
  id: number
  scheduled: boolean
}

/** Some recorded jobs could not be re-enabled; the key still lists them. */
export class CompressionResumeError extends Error {
  readonly jobIds: number[]

  constructor(jobIds: number[]) {
    super(
      `Could not re-enable compression jobs [${jobIds.join(", ")}]; they stay listed in _shard_meta "${COMPRESSION_PAUSED_KEY}". Re-enable by hand: ${jobIds.map(resumeJobSql).join("; ")}`,
    )
    this.name = "CompressionResumeError"
    this.jobIds = jobIds
  }
}

const resumeJobSql = (jobId: number): string =>
  `SELECT alter_job(${jobId}, scheduled => true)`

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })

/**
 * Stops a run after its current batch on SIGINT/SIGTERM, so its `finally`
 * re-enables the compression jobs. `process.on` (not `once`): a second Ctrl-C
 * during the wind-down does not kill the process.
 */
export const abortOnTermination = (): AbortSignal => {
  const abort = new AbortController()
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      console.log(
        "Stopping after the current batch, then re-enabling the compression jobs...",
      )
      abort.abort()
    })
  }
  return abort.signal
}

const COMPRESSION_JOBS_WHERE = sql`
  hypertable_schema = current_schema()
  AND hypertable_name IN ('Message', 'Attachment')
  AND proc_name = 'policy_compression'`

const listCompressionJobs = async (
  client: SqlExecutor,
): Promise<CompressionJob[]> => {
  const result = await client.execute<CompressionJob>(sql`
    SELECT job_id AS id, scheduled FROM timescaledb_information.jobs
    WHERE ${COMPRESSION_JOBS_WHERE}
    ORDER BY job_id
  `)
  return result.rows
}

/** Any Message/Attachment compression job running right now, whoever paused it. */
const countRunningJobs = async (client: SqlExecutor): Promise<number> => {
  const result = await client.execute<{ running: number }>(sql`
    SELECT count(*)::int AS running FROM timescaledb_information.job_stats
    WHERE job_status = 'Running' AND job_id IN (
      SELECT job_id FROM timescaledb_information.jobs WHERE ${COMPRESSION_JOBS_WHERE})
  `)
  return result.rows[0]?.running ?? 0
}

/** A key that is not a JSON array of integers is an error: guessing "no jobs" could leave jobs paused for good. */
const parseJobIds = (raw: string): number[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    console.error(
      `_shard_meta "${COMPRESSION_PAUSED_KEY}" is not valid JSON:`,
      raw,
    )
    throw new Error(corruptKeyMessage(raw), { cause })
  }
  if (!(Array.isArray(parsed) && parsed.every(Number.isInteger))) {
    console.error(
      `_shard_meta "${COMPRESSION_PAUSED_KEY}" is not an array of job ids:`,
      raw,
    )
    throw new Error(corruptKeyMessage(raw))
  }
  return parsed as number[]
}

const corruptKeyMessage = (raw: string): string =>
  `_shard_meta "${COMPRESSION_PAUSED_KEY}" is corrupt (${raw}). Check timescaledb_information.jobs for paused Message/Attachment compression jobs, re-enable them with alter_job, then delete the key.`

/**
 * Re-enables the jobs listed in the recovery key, then deletes the key. The
 * caller must hold the maintenance lock on this connection. When a job cannot be
 * re-enabled the key keeps just the failed ids, the SQL to run by hand is
 * printed, and `CompressionResumeError` is thrown. Returns the ids resumed.
 */
export const resumeRecordedCompression = async (
  client: SqlExecutor,
): Promise<number[]> => {
  const raw = await readShardMeta(client, COMPRESSION_PAUSED_KEY)
  if (raw === null) {
    return []
  }
  const existing = new Set(
    (await listCompressionJobs(client)).map((job) => job.id),
  )
  const resumable = parseJobIds(raw).filter((id) => existing.has(id))
  const failed: number[] = []
  for (const id of resumable) {
    try {
      await client.execute(sql`SELECT alter_job(${id}, scheduled => true)`)
    } catch (error) {
      failed.push(id)
      console.error(`Could not re-enable compression job ${id}:`, error)
    }
  }
  if (failed.length > 0) {
    const error = new CompressionResumeError(failed)
    console.error(error.message)
    await writeShardMeta(client, COMPRESSION_PAUSED_KEY, JSON.stringify(failed))
    throw error
  }
  await deleteShardMeta(client, COMPRESSION_PAUSED_KEY)
  if (resumable.length > 0) {
    console.log(`Compression jobs resumed: [${resumable.join(", ")}]`)
  }
  return resumable
}

/** `--mode=resume-compression`: resumes the jobs of a recovery key left by a killed run. */
export const resumeCompressionUnderLock = (
  client: MessageShardDatabaseClient,
): Promise<number[]> =>
  withFloorMaintenanceLock(client, (locked) =>
    resumeRecordedCompression(locked),
  )

/**
 * Recovery through ANOTHER connection when the lock connection failed. Another
 * run may have taken the lock (and written its own key) since the old
 * connection's lock was dropped, so the recovery first takes the same
 * maintenance lock, without blocking, and only then rereads the key. When
 * another run holds it, the jobs and the key are left to that run.
 */
const recoverThroughPool = async (
  pool: MessageShardDatabaseClient,
  lockWaitMs: number,
): Promise<void> => {
  const connection = await pool.$client.connect()
  connection.on("error", ignoreIdleError)
  let healthy = true
  try {
    const deadline = Date.now() + lockWaitMs
    let held = await tryAcquireLock(connection)
    while (!held && Date.now() < deadline) {
      await sleep(RECOVERY_LOCK_POLL_MS)
      held = await tryAcquireLock(connection)
    }
    if (!held) {
      // Leave the jobs and the key to the run that holds the lock, but never
      // report success while compression may still be paused.
      throw new Error(
        `Another floor maintenance run holds the lock, so the compression jobs listed in _shard_meta "${COMPRESSION_PAUSED_KEY}" may still be paused. When it ends, run --mode=resume-compression.`,
      )
    }
    try {
      await resumeRecordedCompression(createMessageShardClient(connection))
    } finally {
      healthy = await releaseLock(connection)
    }
  } catch (error) {
    if (!(error instanceof CompressionResumeError)) {
      healthy = false
    }
    throw error
  } finally {
    connection.off("error", ignoreIdleError)
    connection.release(healthy ? undefined : true)
  }
}

/** Resumes on the locked connection; when that fails, frees its pool slot and recovers through another connection. */
const resumeAfterRun = async (
  locked: SqlExecutor,
  pool: MessageShardDatabaseClient,
  lockWaitMs: number,
): Promise<void> => {
  try {
    await resumeRecordedCompression(locked)
    return
  } catch (error) {
    if (error instanceof CompressionResumeError) {
      throw error
    }
    console.error(
      "Could not resume the compression jobs on the lock connection; recovering through another connection:",
      error,
    )
  }
  abandonLockConnection(locked)
  await recoverThroughPool(pool, lockWaitMs)
}

/**
 * Runs `work` with the `policy_compression` jobs of Message and Attachment
 * paused: they rewrite chunks and take chunk locks, and one running beside
 * these scripts can deadlock them. Take the maintenance lock first and pass its
 * client as `locked` (pause, wait and the record in `_shard_meta` use that
 * connection). Resume uses `locked`; only when that fails (the lock connection
 * died) is it destroyed and `pool` (a pool-backed client of the same database)
 * used, and then only after taking the maintenance lock there and rereading the
 * key, so another run's jobs and key are never touched.
 * - Only jobs that are scheduled are paused (one an operator paused stays
 *   paused; at start such jobs are logged).
 * - The ids are written to `COMPRESSION_PAUSED_KEY` before pausing. A key left
 *   by a run that was killed is resumed first, before anything is paused.
 * - Waits (up to `waitTimeoutMs`) for ANY running compression job, then throws
 *   after re-enabling.
 * - A job that cannot be re-enabled keeps the key, prints the SQL and throws
 *   `CompressionResumeError`; when `work` failed too, both are thrown in an
 *   `AggregateError`.
 */
export const withCompressionPaused = async <T>(
  locked: SqlExecutor,
  pool: MessageShardDatabaseClient,
  work: () => Promise<T>,
  options: CompressionPauseOptions = {},
): Promise<T> => {
  const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_PAUSE_WAIT_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_PAUSE_POLL_MS
  const lockWaitMs = options.recoveryLockWaitMs ?? DEFAULT_RECOVERY_LOCK_WAIT_MS
  await resumeRecordedCompression(locked)
  await options.beforePause?.()
  const jobs = await listCompressionJobs(locked)
  const leftByOthers = jobs.filter((job) => !job.scheduled).map((job) => job.id)
  if (leftByOthers.length > 0) {
    console.warn(
      `Compression jobs left paused by someone else: [${leftByOthers.join(", ")}]`,
    )
  }
  const toPause = jobs.filter((job) => job.scheduled).map((job) => job.id)
  if (toPause.length > 0) {
    await writeShardMeta(
      locked,
      COMPRESSION_PAUSED_KEY,
      JSON.stringify(toPause),
    )
  }
  let result: T | undefined
  let failure: { error: unknown } | null = null
  try {
    for (const id of toPause) {
      await locked.execute(sql`SELECT alter_job(${id}, scheduled => false)`)
    }
    if (toPause.length > 0) {
      console.log(
        `Compression jobs paused: [${toPause.join(", ")}]; if this process is killed, run --mode=resume-compression, or: ${toPause.map(resumeJobSql).join("; ")}`,
      )
    }
    const deadline = Date.now() + waitTimeoutMs
    while ((await countRunningJobs(locked)) > 0) {
      if (options.abortSignal?.aborted) {
        throw new Error(
          "Stopped while waiting for a compression job; the jobs were re-enabled.",
        )
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `A compression job was still running after ${waitTimeoutMs} ms; the jobs were re-enabled. Retry when it has finished.`,
        )
      }
      await sleep(pollIntervalMs, options.abortSignal)
    }
    if (options.abortSignal?.aborted) {
      throw new Error(
        "Stopped before the work started; the jobs were re-enabled.",
      )
    }
    result = await work()
  } catch (error) {
    failure = { error }
  }
  try {
    await resumeAfterRun(locked, pool, lockWaitMs)
  } catch (cleanupError) {
    if (failure) {
      throw new AggregateError(
        [failure.error, cleanupError],
        "The run failed and its compression jobs could not be re-enabled.",
      )
    }
    throw cleanupError
  }
  if (failure) {
    throw failure.error
  }
  return result as T
}

/**
 * The message databases a run targets, chosen BEFORE any connection is made:
 * `--shard=<id>` looks the record up in the registry and connects to that one
 * only, so an unreachable unrelated shard never blocks it; without `--shard`
 * every readable database is targeted and an unreachable one fails the run.
 */
export const selectTargets = async (
  manager: MessageShardConnectionManager,
  shardId: string | null,
): Promise<ReadableShard[]> => {
  if (shardId === null) {
    const { readable, unavailable } = await manager.discoverReadableShards()
    const [first] = unavailable
    if (first) {
      throw first.error
    }
    return readable
  }
  const shard = (await new MessageShardRegistry(db).listAll()).find(
    (record) => record.id === shardId,
  )
  if (!shard) {
    throw new Error(`No message database matches --shard=${shardId}`)
  }
  return [{ client: await manager.getShardClient(shard), shard }]
}

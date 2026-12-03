import { type DatabaseClient, db, sql } from "@chatbotx.io/database/client"
import { WorkspacePurgeIncompleteError } from "../errors"
import { logger } from "../logger"

const PURGE_LOCK_TIMEOUT = "2s"
const PURGE_STATEMENT_TIMEOUT = "30s"

const getPostgresErrorCode = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null || !("code" in value)) {
    return
  }
  return value.code
}

export const isPurgeTimeoutError = (err: unknown): boolean => {
  const code =
    getPostgresErrorCode(err) ??
    getPostgresErrorCode(err instanceof Error ? err.cause : undefined)
  return code === "55P03" || code === "57014"
}

export const pause = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export const assertPurgeDeadline = (
  deadlineAt: number,
  workspaceId: string,
  table: string,
): void => {
  if (Date.now() >= deadlineAt) {
    throw new WorkspacePurgeIncompleteError(workspaceId, table)
  }
}

export const withPurgeTimeouts = async <T>(props: {
  fn: (tx: DatabaseClient) => Promise<T>
  rethrowTimeout?: boolean
  table: string
  workspaceId: string
}): Promise<T> => {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SET LOCAL lock_timeout = ${sql.raw(`'${PURGE_LOCK_TIMEOUT}'`)}`,
      )
      await tx.execute(
        sql`SET LOCAL statement_timeout = ${sql.raw(`'${PURGE_STATEMENT_TIMEOUT}'`)}`,
      )
      return await props.fn(tx)
    })
  } catch (err) {
    if (!isPurgeTimeoutError(err) || props.rethrowTimeout) {
      throw err
    }
    logger.info(
      { table: props.table, workspaceId: props.workspaceId },
      "workspace-purge: timed out, deferring to next run",
    )
    throw new WorkspacePurgeIncompleteError(props.workspaceId, props.table)
  }
}

type BatchResult<T> = {
  count: number
  value: T
}

export const drainInBatches = async <T>(props: {
  afterBatch?: (value: T) => Promise<void>
  batchSize: number
  deadlineAt: number
  maxBatches: number
  runBatch: (tx: DatabaseClient) => Promise<BatchResult<T>>
  table: string
  workspaceId: string
}): Promise<number> => {
  let total = 0

  for (let batch = 0; batch < props.maxBatches; batch += 1) {
    assertPurgeDeadline(props.deadlineAt, props.workspaceId, props.table)
    const result = await withPurgeTimeouts({
      fn: props.runBatch,
      table: props.table,
      workspaceId: props.workspaceId,
    })
    total += result.count

    if (result.count === 0) {
      return total
    }

    await props.afterBatch?.(result.value)

    if (result.count < props.batchSize) {
      return total
    }
  }

  throw new WorkspacePurgeIncompleteError(props.workspaceId, props.table)
}

/** Stored objects deleted per batch of a workspace purge. */
const STORED_OBJECT_PURGE_BATCH_SIZE = 100
/** Batches one purge pass runs; what is left is finished by the next pass. */
const STORED_OBJECT_PURGE_MAX_BATCHES = 50

const isPastDeadline = (deadlineAt: number | undefined): boolean =>
  deadlineAt !== undefined && Date.now() >= deadlineAt

/**
 * Deletes a workspace's rows that own a stored object: each object first, then
 * its row, because the final workspace cascade drops rows but never objects.
 * Bounded: a batch at a time, a limited number of batches per pass. A failed
 * object delete stops the pass with the row kept, so the next pass retries it
 * (S3 treats a missing object as deleted). The list and row delete run under
 * the purge timeouts and the pass stops, incomplete, once `deadlineAt` (epoch
 * ms) has passed; the storage call is made outside any transaction.
 */
export const drainStoredObjects = async <TRow extends { id: string }>(props: {
  batchSize?: number
  deadlineAt?: number
  deleteObject: (path: string) => Promise<unknown>
  deleteRow: (id: string, tx: DatabaseClient) => Promise<void>
  listBatch: (limit: number, tx: DatabaseClient) => Promise<TRow[]>
  logLabel: string
  maxBatches?: number
  objectPath: (row: TRow) => string
  table: string
  workspaceId: string
}): Promise<{ complete: boolean; deleted: number }> => {
  const batchSize = props.batchSize ?? STORED_OBJECT_PURGE_BATCH_SIZE
  const maxBatches = props.maxBatches ?? STORED_OBJECT_PURGE_MAX_BATCHES
  let deleted = 0

  for (let batch = 0; batch < maxBatches; batch++) {
    if (isPastDeadline(props.deadlineAt)) {
      return { complete: false, deleted }
    }
    const rows = await withPurgeTimeouts({
      fn: (tx) => props.listBatch(batchSize, tx),
      table: props.table,
      workspaceId: props.workspaceId,
    })
    for (const row of rows) {
      if (isPastDeadline(props.deadlineAt)) {
        return { complete: false, deleted }
      }
      try {
        await props.deleteObject(props.objectPath(row))
      } catch (err) {
        logger.warn(
          { err, rowId: row.id, workspaceId: props.workspaceId },
          `${props.logLabel}: could not delete the stored object, retrying on the next pass`,
        )
        return { complete: false, deleted }
      }
      await withPurgeTimeouts({
        fn: (tx) => props.deleteRow(row.id, tx),
        table: props.table,
        workspaceId: props.workspaceId,
      })
      deleted++
    }
    if (rows.length < batchSize) {
      return { complete: true, deleted }
    }
  }
  return { complete: false, deleted }
}

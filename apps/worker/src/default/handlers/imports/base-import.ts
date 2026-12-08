import { auditService } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { importService } from "@chatbotx.io/business/import"
import {
  type ImportFormat,
  type ImportType,
  importFormats,
} from "@chatbotx.io/database/partials"
import type {
  fileModel,
  ImportErrorSample,
  importModel,
} from "@chatbotx.io/database/schema"
import { uploader } from "@chatbotx.io/filesystem"
import {
  getImportEntry,
  resolveImportFormatLimits,
  toXlsxLimits,
} from "@chatbotx.io/imports"
import {
  createImportRowParser,
  XlsxLimitError,
} from "@chatbotx.io/imports/parsers"
import { createByteLimitedStream } from "@chatbotx.io/imports/stream-guard"
import { logger } from "../../../lib/logger"

const BYTES_PER_MB = 1024 * 1024
// L-5: Flushing every 100 rows at concurrency=5 creates noticeable write
// churn on the Import table. 500 gives real-time-ish progress with far
// fewer round-trips.
const COUNTER_FLUSH_EVERY = 500
const IMPORT_BATCH_SIZE = 1000

/** The file has more data rows than the format's cap; the rows before it were processed, none past it. */
export class ImportRowLimitError extends ChatbotXException {
  readonly maxRows: number

  /** `code` is what a handler that settles its own states records: the same one the header read refuses an XLSX with. */
  constructor(maxRows: number) {
    super(`Row limit exceeded (${maxRows})`, "importTooManyRows")
    this.maxRows = maxRows
  }
}

/** An XLSX over its row cap fails inside the parser (re-wrapped as "Invalid XLSX file", the cause kept): the same limit outcome as a streamed file over the cap. */
const toRowLimitError = (error: unknown, maxRows: number): unknown => {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof XlsxLimitError && current.kind === "rows") {
      return new ImportRowLimitError(maxRows)
    }
  }
  return error
}

/** The import as stored: everything a run needs to claim it and to end it. */
export type ImportBaseRow = typeof importModel.$inferSelect

/** An import as the job loads it: the file may be gone and the format is not yet checked. */
export type PendingImportRow = ImportBaseRow & {
  file: typeof fileModel.$inferSelect | null
}

export type ImportRow = ImportBaseRow & {
  file: typeof fileModel.$inferSelect
  format: ImportFormat
}

/** The file and format a run reads; the reason when there is nothing it can read. */
export const resolveRunnableImport = (
  pending: PendingImportRow,
): { ok: true; row: ImportRow } | { ok: false; reason: string } => {
  if (!pending.file) {
    return { ok: false, reason: "Associated file not found" }
  }
  const format = importFormats.safeParse(pending.format)
  if (!format.success) {
    return { ok: false, reason: `Unknown import format: ${pending.format}` }
  }
  return {
    ok: true,
    row: { ...pending, file: pending.file, format: format.data },
  }
}

type Counters = {
  processed: number
  success: number
  failed: number
}

export type BatchResult = {
  success: number
  failed: number
  errors?: ImportErrorSample[]
  /**
   * Opt-in. The batch was NOT stored and the run must stop without a terminal
   * state (it is requeued): the rows of this batch count as not processed.
   */
  requeue?: boolean
  /**
   * Opt-in. The batch was NOT stored because this run no longer owns the import
   * (another worker took it over): the run stops and writes nothing more.
   */
  abandon?: boolean
}

/** How a run ended, as an opt-in `settle` hook receives it. */
export type ImportSettlement<TDeps> = {
  row: ImportBaseRow
  /** This run's claim: the token every terminal write of a type that owns its runs is fenced by. */
  claimToken: string
  outcome:
    | { kind: "completed" | "cancelled" | "requeued" }
    | { kind: "failed"; error: unknown; code?: string }
  counters: Counters
  errorSample: ImportErrorSample[]
  /** Absent when the run ended before `prepare` finished. */
  deps?: TDeps
}

export type ImportPrepareResult<TDeps> =
  | { ok: true; deps: TDeps }
  | { ok: false; reason: string; code?: string }

export type ImportTypeHandler<TMeta, TDeps, TRow extends object> = {
  type: ImportType
  parseMeta: (raw: unknown) => TMeta
  prepare: (ctx: {
    row: ImportRow
    meta: TMeta
    claimToken: string
  }) => Promise<ImportPrepareResult<TDeps>>
  // Per-record CPU transform. No DB access — runs once per parsed row.
  processRow: (
    deps: TDeps,
    rawRow: Record<string, unknown>,
    meta: TMeta,
    context: { rowNumber: number },
  ) => TRow | null | { error: string; code?: string }
  // Bulk DB write for a chunk of up to IMPORT_BATCH_SIZE transformed rows.
  processBatch: (
    deps: TDeps,
    rows: TRow[],
    ctx: { row: ImportRow; meta: TMeta; claimToken: string },
  ) => Promise<BatchResult>
  /**
   * Optional post-completion hook, run AFTER the import row is marked
   * completed. Must not throw the import into a failed state — the pipeline
   * logs and swallows its errors.
   */
  finalize?: (ctx: {
    row: ImportRow
    meta: TMeta
    deps: TDeps
  }) => Promise<void>
  /**
   * Opt-in. Takes the run atomically instead of the unconditional
   * `markProcessing`, under the run's `claimToken`: false means another worker owns
   * it or it can no longer run (cancelled, finished), and the job returns without
   * touching the row.
   */
  claim?: (row: ImportBaseRow, claimToken: string) => Promise<boolean>
  /**
   * Opt-in. Checked between batches; true ends the run as `cancelled` with the
   * counters so far. Handlers that do not set it run to the end as before.
   */
  shouldStop?: (ctx: {
    row: ImportRow
    meta: TMeta
    deps: TDeps
    claimToken: string
  }) => Promise<boolean>
  /**
   * Opt-in. Writes the terminal state itself (a type whose terminal states are
   * immutable writes `WHERE status = 'processing'`) instead of
   * `importService.complete` / `fail`.
   */
  settle?: (ctx: ImportSettlement<TDeps>) => Promise<void>
}

/** Why a run stopped reading before the end of the file, when it did. */
type RunHalt = "stopped" | "requeued" | "abandoned"

export const runImportPipeline = async <TMeta, TDeps, TRow extends object>(
  pending: PendingImportRow,
  handler: ImportTypeHandler<TMeta, TDeps, TRow>,
  /** Owns this run: a type that claims its runs fences every write of the run by it. */
  claimToken: string,
): Promise<void> => {
  const counters: Counters = { processed: 0, success: 0, failed: 0 }
  const errorSample: ImportErrorSample[] = []
  let deps: TDeps | undefined

  // A handler that owns its terminal states writes them through `settle`; the
  // others keep the unconditional `importService` writes.
  const fail = async (
    error: unknown,
    options: { withCounters?: boolean; code?: string } = {},
  ): Promise<void> => {
    const { withCounters = false, code } = options
    if (handler.settle) {
      await handler.settle({
        row: pending,
        claimToken,
        outcome: { kind: "failed", error, code },
        counters,
        errorSample,
        deps,
      })
      return
    }
    await (withCounters
      ? importService.fail(pending.id, error, counters, errorSample)
      : importService.fail(pending.id, error))
  }

  if (handler.claim && !(await handler.claim(pending, claimToken))) {
    logger.info(
      `Import ${pending.id} is not claimable (running elsewhere or finished); skipping`,
    )
    return
  }

  // After the claim, so a type that owns its runs ends an unrunnable import
  // through its own fenced write instead of leaving it pending for the sweep.
  const runnable = resolveRunnableImport(pending)
  if (!runnable.ok) {
    logger.warn(`Import ${pending.id} cannot run: ${runnable.reason}`)
    await fail(runnable.reason)
    return
  }
  const { row } = runnable

  let meta: TMeta
  try {
    meta = handler.parseMeta(row.meta)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid meta"
    await fail(message)
    return
  }

  const config = getImportEntry(handler.type).config
  if (!config.acceptedFormats.includes(row.format)) {
    await fail(`${row.format} is not supported for ${handler.type} imports`)
    return
  }

  if (!handler.claim) {
    await importService.markProcessing(row.id)
  }

  let prepared: ImportPrepareResult<TDeps>
  try {
    prepared = await handler.prepare({ row, meta, claimToken })
  } catch (error) {
    logger.error({ err: error }, `Import ${row.id} prepare failed`)
    // A handler that settles its own states gets the thrown value; the others
    // keep the message the run-level catch has always written.
    if (handler.settle || !(error instanceof Error)) {
      await fail(error)
    } else {
      await fail(error.message)
    }
    return
  }
  if (!prepared.ok) {
    await fail(prepared.reason, { code: prepared.code })
    return
  }
  deps = prepared.deps

  // The format's own caps (an XLSX workbook is held whole in memory), else the
  // type-wide ones.
  const formatLimits = resolveImportFormatLimits(config, row.format)
  const { maxRows, maxFileSizeMB } = formatLimits
  const maxBytes = maxFileSizeMB * BYTES_PER_MB

  const captureErrors = (errors: ImportErrorSample[]): void => {
    const remaining = 50 - errorSample.length
    if (remaining > 0) {
      errorSample.push(...errors.slice(0, remaining))
    }
  }
  let parser: AsyncIterable<Record<string, unknown>>
  try {
    const { stream } = await loadImportObject({
      importId: row.id,
      path: row.file.path,
      maxBytes,
    })
    parser = createImportRowParser(
      row.format,
      stream,
      toXlsxLimits(formatLimits),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : "Parser error"
    // H-5: `err` key required for pino stack-trace serialization.
    logger.error({ err: error }, `Import ${row.id} parser init failed`)
    await fail(message)
    return
  }

  const stopRequested = async (): Promise<boolean> =>
    (await handler.shouldStop?.({
      row,
      meta,
      deps: prepared.deps,
      claimToken,
    })) ?? false

  let buffer: TRow[] = []
  // Stores the buffered rows; the halt reason when the run must stop at once.
  const flushBatch = async (): Promise<RunHalt | undefined> => {
    if (buffer.length === 0) {
      return
    }
    const batch = buffer
    buffer = []
    const result = await handler.processBatch(prepared.deps, batch, {
      row,
      meta,
      claimToken,
    })
    if (result.abandon) {
      // Nothing of this batch was stored and the import is another run's now.
      return "abandoned"
    }
    if (result.requeue) {
      // Nothing of this batch was stored: its rows are not processed yet.
      counters.processed -= batch.length
      return "requeued"
    }
    counters.success += result.success
    counters.failed += result.failed
    captureErrors(result.errors ?? [])
    return
  }

  let lastFlushAt = 0
  let halt: RunHalt | undefined
  let rowLimitHit = false
  try {
    for await (const rawRow of parser) {
      if (counters.processed >= maxRows) {
        // Stop reading, but still store the rows already counted: they are
        // flushed below, then the run ends failed with the limit reason.
        rowLimitHit = true
        break
      }
      counters.processed += 1

      const mapped = handler.processRow(prepared.deps, rawRow, meta, {
        rowNumber: counters.processed + 1,
      })
      if (mapped && !("error" in mapped)) {
        buffer.push(mapped)
        if (buffer.length >= IMPORT_BATCH_SIZE) {
          halt = await flushBatch()
          if (!halt && (await stopRequested())) {
            halt = "stopped"
          }
          if (halt) {
            break
          }
        }
      } else {
        counters.failed += 1
        captureErrors([
          {
            row: counters.processed + 1,
            reason: mapped && "error" in mapped ? mapped.error : "Invalid row",
            ...(mapped && "error" in mapped && mapped.code
              ? { code: mapped.code }
              : {}),
          },
        ])
      }

      if (counters.processed - lastFlushAt >= COUNTER_FLUSH_EVERY) {
        lastFlushAt = counters.processed
        await importService
          .flushProgress({
            importId: row.id,
            counters,
            errorSample,
            claimToken: handler.claim ? claimToken : undefined,
          })
          .catch((error) =>
            logger.error({ err: error }, "Counter flush failed"),
          )
        // Also between the batches: a long file of rows that fail validation
        // never fills a batch, and a cancel must still stop it.
        if (await stopRequested()) {
          // The rows still buffered were read but not stored: they are not
          // processed, so a cancelled import never stores a row after the stop.
          counters.processed -= buffer.length
          buffer = []
          halt = "stopped"
          break
        }
      }
    }
    if (!halt) {
      halt = await flushBatch()
    }
    if (rowLimitHit && !halt) {
      throw new ImportRowLimitError(maxRows)
    }
  } catch (thrown) {
    const error = toRowLimitError(thrown, maxRows)
    logger.error({ err: thrown }, `Import ${row.id} stream error`)
    await fail(error, {
      withCounters: true,
      code: error instanceof ImportRowLimitError ? error.code : undefined,
    })
    return
  }

  if (halt === "abandoned") {
    logger.warn(
      `Import ${row.id} was taken over by another run; this run wrote nothing more`,
    )
    return
  }

  const endKind = { stopped: "cancelled", requeued: "requeued" } as const
  if (handler.settle) {
    await handler.settle({
      row,
      claimToken,
      outcome: { kind: halt ? endKind[halt] : "completed" },
      counters,
      errorSample,
      deps: prepared.deps,
    })
  } else {
    await importService.complete({
      importId: row.id,
      counters,
      errorSample,
    })
  }

  if (handler.finalize && !halt) {
    try {
      await handler.finalize({ row, meta, deps: prepared.deps })
    } catch (error) {
      // The import itself already completed — a finalize failure must not
      // flip it to failed or crash the job.
      logger.error({ err: error }, `Import ${row.id} finalize failed`)
    }
  }

  // Matches PLAN-audit-log.md Phase 7 step 6's original gating: only contact
  // imports are audited (coupons/products are silently skipped), and only
  // when the import has an attributable requester.
  if (row.type === "contacts" && row.userId) {
    await auditService.record({
      action: "import",
      detail: "imported contacts",
      userId: row.userId,
      workspaceId: row.workspaceId,
      source: "default:runImportPipeline",
    })
  }
}

const loadImportObject = async (input: {
  importId: string
  path: string
  maxBytes: number
}): Promise<{ stream: import("node:stream").Readable }> => {
  let headSize: number | null = null
  try {
    const head = await uploader.headObject(input.path)
    headSize = head.ContentLength ?? null
  } catch (error) {
    logger.warn(
      { err: error },
      `Import ${input.importId} headObject failed, falling back to stream`,
    )
  }

  if (headSize != null && headSize > input.maxBytes) {
    throw new Error(`File exceeds ${input.maxBytes / BYTES_PER_MB}MB limit`)
  }

  const object = await uploader.getObjectStream(input.path)
  const objectSize = object.contentLength ?? null
  if (objectSize != null && objectSize > input.maxBytes) {
    throw new Error(`File exceeds ${input.maxBytes / BYTES_PER_MB}MB limit`)
  }

  return {
    stream: createByteLimitedStream(object.stream, {
      maxBytes: input.maxBytes,
      errorMessage: `File exceeds ${input.maxBytes / BYTES_PER_MB}MB limit`,
    }),
  }
}

import { toPublicErrorMessage } from "@chatbotx.io/business/errors"
import {
  CONVERSION_EVENT_IMPORT_STALE_AFTER_MS,
  importService,
} from "@chatbotx.io/business/import"
import { ConversionImportRunLostError } from "@chatbotx.io/business/meta-conversions/bulk-store"
import {
  type ConversionEventImportContext,
  type ConversionEventImportRow,
  ConversionImportCongestedError,
  prepareConversionEventImport,
  processConversionEventImportBatch,
} from "@chatbotx.io/business/meta-conversions/conversion-event-import"
import { extractConversionEventRow } from "@chatbotx.io/business/meta-conversions/conversion-event-import-row"
import { conversionImportFailures } from "@chatbotx.io/business/meta-conversions/import-error-table"
import {
  type ConversionEventImportMeta,
  type ConversionEventImportReason,
  conversionEventImportFailureCodes,
  conversionEventImportMetaSchema,
} from "@chatbotx.io/database/partials"
import { logger } from "../../../../../lib/logger"
import {
  type BatchResult,
  type ImportBaseRow,
  type ImportPrepareResult,
  type ImportRow,
  ImportRowLimitError,
  type ImportSettlement,
  type ImportTypeHandler,
} from "../../base-import"

type ConversionEventImportDeps = {
  context: ConversionEventImportContext
  /** Rows by what became of them, for the result summary; the file's own `invalid` rows are counted too. */
  counts: Partial<Record<ConversionEventImportReason, number>>
}

const GENERIC_FAILURE = conversionImportFailures.importFailed
const STORED_REASONS: ReadonlySet<ConversionEventImportReason> = new Set([
  "matched",
  "offline",
])

const tally = (
  counts: ConversionEventImportDeps["counts"],
  reason: ConversionEventImportReason,
): void => {
  counts[reason] = (counts[reason] ?? 0) + 1
}

const claim = (row: ImportBaseRow, claimToken: string): Promise<boolean> =>
  importService.claimConversionEventRun({
    importId: row.id,
    claimToken,
    staleAfterMs: CONVERSION_EVENT_IMPORT_STALE_AFTER_MS,
  })

const prepare = async ({
  row,
  meta,
  claimToken,
}: {
  row: ImportRow
  meta: ConversionEventImportMeta
  claimToken: string
}): Promise<ImportPrepareResult<ConversionEventImportDeps>> => {
  if (!row.inboxId) {
    return {
      ok: false,
      reason: conversionImportFailures.noDestination,
      code: "noDestination",
    }
  }
  const prepared = await prepareConversionEventImport({
    importId: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    inboxId: row.inboxId,
    claimToken,
    settings: meta,
  })
  return prepared.ok
    ? { ok: true, deps: { context: prepared.context, counts: {} } }
    : prepared
}

const processBatch = async (
  deps: ConversionEventImportDeps,
  rows: ConversionEventImportRow[],
): Promise<BatchResult> => {
  let outcomes: Awaited<ReturnType<typeof processConversionEventImportBatch>>
  try {
    outcomes = await processConversionEventImportBatch(deps.context, rows)
  } catch (error) {
    if (error instanceof ConversionImportCongestedError) {
      return { success: 0, failed: 0, requeue: true }
    }
    if (error instanceof ConversionImportRunLostError) {
      return { success: 0, failed: 0, abandon: true }
    }
    throw error
  }
  let success = 0
  const errors: NonNullable<BatchResult["errors"]> = []
  for (const outcome of outcomes) {
    tally(deps.counts, outcome.reason)
    if (STORED_REASONS.has(outcome.reason)) {
      success += 1
    } else {
      errors.push({
        row: outcome.rowNumber,
        reason: outcome.error?.message ?? "The row was not imported.",
        code: outcome.error?.code ?? outcome.reason,
      })
    }
  }
  return { success, failed: rows.length - success, errors }
}

const shouldStop = ({
  row,
  claimToken,
}: {
  row: ImportRow
  claimToken: string
}): Promise<boolean> =>
  importService.isConversionEventRunStopRequested({
    importId: row.id,
    claimToken,
  })

/** The message stored with a failed run: a file over the row cap names the limit; any other failure is sanitized. */
const failureMessageOf = (error: unknown): string =>
  error instanceof ImportRowLimitError
    ? `${conversionImportFailures.importTooManyRows} The limit is ${error.maxRows} rows.`
    : toPublicErrorMessage(error, GENERIC_FAILURE)

/** The terminal write: only while the import is still `processing` under this run's claim, so a finished, cancelled or taken-over import never changes. */
const settle = async (
  settlement: ImportSettlement<ConversionEventImportDeps>,
): Promise<void> => {
  const { outcome } = settlement
  if (outcome.kind === "requeued") {
    await importService.requeueCongestedConversionEventImport({
      importId: settlement.row.id,
      claimToken: settlement.claimToken,
    })
    return
  }
  const failureCode =
    outcome.kind === "failed"
      ? (conversionEventImportFailureCodes.find(
          (code) => code === outcome.code,
        ) ?? "importFailed")
      : undefined
  const written = await importService.finalizeConversionEventRun({
    importId: settlement.row.id,
    claimToken: settlement.claimToken,
    status: outcome.kind === "failed" ? "failed" : outcome.kind,
    counters: settlement.counters,
    errorSample: settlement.errorSample,
    errorMessage:
      outcome.kind === "failed" ? failureMessageOf(outcome.error) : null,
    resultSummary: {
      countsByReason: settlement.deps?.counts ?? {},
      ...(failureCode && { failureCode }),
    },
  })
  if (!written) {
    logger.warn(
      { importId: settlement.row.id },
      "Conversion import was already finished or taken over; its result was not rewritten",
    )
  }
}

export const conversionEventsImportHandler: ImportTypeHandler<
  ConversionEventImportMeta,
  ConversionEventImportDeps,
  ConversionEventImportRow
> = {
  type: "conversionEvents",
  parseMeta: (raw) => conversionEventImportMetaSchema.parse(raw),
  claim,
  prepare,
  processRow: (deps, rawRow, meta, { rowNumber }) => {
    const result = extractConversionEventRow(rawRow, meta.columnMap, {
      rowNumber,
      timezone: meta.timezone,
    })
    if (result.ok) {
      return result.row
    }
    tally(deps.counts, result.reason)
    return { error: result.error, code: result.code }
  },
  processBatch,
  shouldStop,
  settle,
}

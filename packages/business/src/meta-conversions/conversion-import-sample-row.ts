import type {
  ConversionEventImportMeta,
  ConversionEventImportReason,
} from "@chatbotx.io/database/partials"
import { importTypes } from "@chatbotx.io/database/partials"
import {
  CONVERSION_IMPORT_FIRST_DATA_ROW,
  CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
  metaCapiTestEventCodeSchema,
} from "@chatbotx.io/utils/meta-capi"
import { peekImportRows } from "../import/peek-headers"
import { workspaceService } from "../workspace/service"
import {
  type ConversionEventImportContext,
  prepareConversionImportRows,
} from "./conversion-event-import"
import { extractConversionEventRow } from "./conversion-event-import-row"
import { createStoreCurrencyReader } from "./default-currency"
import { selectConnectedDestination } from "./destination"
import { MetaConversionsRequestError } from "./errors"
import { ConversionEventImportError } from "./import-error-table"
import { assertConversionImportSettings } from "./import-settings"
import { createTestPoster, isProviderException } from "./offline-event"

/** The settings of the import the sample is a test of (the wizard's mapping step). */
export type ConversionImportSampleSettings = Pick<
  ConversionEventImportMeta,
  | "columnMap"
  | "defaultEventName"
  | "defaultCurrency"
  | "allowDuplicates"
  | "matchContactsByEmailOrPhone"
> & { timezone?: string }

export type ConversionImportSampleResult = {
  /** The row's number in the file (the header is row 1). */
  rowNumber: number
  matchedAs: "chat" | "inStore"
  /** The Meta event name that was posted. */
  event: string
  sent: true
}

/**
 * Sends one data row of an uploaded conversion file to Meta's Test Events, with
 * the code of this call (never stored), so a seller sees one event arrive before
 * running the import. The row is the one named by `rowNumber` (the header is 1),
 * else the first of the file's first `CONVERSION_IMPORT_SAMPLE_SCAN_ROWS` rows
 * that the import would accept (one bounded read); when none passes, the first
 * row's refusal is reported. The row goes through the import's own reading and
 * matching (`extractConversionEventRow`, `prepareConversionImportRows`: one
 * batch lookup for all the scanned rows, like the import's), so what the sample
 * accepts is what the import would accept for these reasons. Nothing is stored,
 * reserved or counted, and no import exists.
 *
 * Refusals are declared errors: `ConversionEventImportError` for the file and
 * the row (`sampleRowRefused` carries the row's `reason` and `rowCode` in
 * `data`), `MetaConversionsRequestError` for the code, the destination and
 * Meta's own rejection.
 */
export async function sendConversionImportSampleRow(input: {
  workspaceId: string
  fileId: string
  /** Omitted: the workspace's only connected destination. */
  destinationKey?: string
  /** Omitted: the first row that passes. */
  rowNumber?: number
  settings: ConversionImportSampleSettings
  testEventCode: string
}): Promise<ConversionImportSampleResult> {
  if (!metaCapiTestEventCodeSchema.safeParse(input.testEventCode).success) {
    throw new MetaConversionsRequestError("testEventCodeInvalid")
  }
  const { settings } = input
  assertConversionImportSettings(settings)
  const [destination, workspace, rawRows] = await Promise.all([
    selectConnectedDestination({
      workspaceId: input.workspaceId,
      destinationKey: input.destinationKey,
    }),
    workspaceService.findById({ id: input.workspaceId }),
    peekImportRows(
      {
        workspaceId: input.workspaceId,
        fileId: input.fileId,
        type: importTypes.enum.conversionEvents,
      },
      input.rowNumber
        ? input.rowNumber - CONVERSION_IMPORT_FIRST_DATA_ROW + 1
        : CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
    ),
  ])
  // An explicit row is the last one read; otherwise every row read is a candidate.
  const candidates = input.rowNumber
    ? rawRows.slice(input.rowNumber - CONVERSION_IMPORT_FIRST_DATA_ROW)
    : rawRows
  if (rawRows.length === 0) {
    throw new ConversionEventImportError("fileHasNoRows")
  }
  if (candidates.length === 0) {
    throw new ConversionEventImportError("sampleRowNotFound")
  }
  const context: ConversionEventImportContext = {
    importId: "sample",
    claimToken: "sample",
    workspaceId: input.workspaceId,
    userId: null,
    destination,
    targetCountry: workspace.targetCountry,
    orderEventDedup: workspace.orderEventDedup,
    settings: {
      defaultEventName: settings.defaultEventName,
      defaultCurrency: settings.defaultCurrency,
      allowDuplicates: settings.allowDuplicates,
      matchContactsByEmailOrPhone: settings.matchContactsByEmailOrPhone,
      dryRun: true,
    },
    now: new Date(),
    storeCurrency: createStoreCurrencyReader(input.workspaceId),
    seenSourceKeys: new Set(),
    seenOrderOccurrences: new Set(),
  }
  const timezone = settings.timezone ?? workspace.timezone
  const firstRowNumber = input.rowNumber ?? CONVERSION_IMPORT_FIRST_DATA_ROW
  const prepared = await pickSampleRow(
    context,
    candidates,
    settings.columnMap,
    { firstRowNumber, timezone },
  )
  const { row, eventName, customer } = prepared
  const post = await createTestPoster({
    workspaceId: input.workspaceId,
    destination,
    testEventCode: input.testEventCode,
    capiLimitedDataUse: workspace.capiLimitedDataUse,
  })
  try {
    await post({
      ...prepared,
      eventId: prepared.sourceKey,
      occurredAt: row.occurredAt,
    })
  } catch (error) {
    if (isProviderException(error)) {
      throw new MetaConversionsRequestError("testEventFailed", error.message)
    }
    throw error
  }
  return {
    rowNumber: row.rowNumber,
    matchedAs: customer.matchedAs,
    event: eventName,
    sent: true,
  }
}

function sampleRowRefused(
  reason: ConversionEventImportReason,
  rowCode: string,
  message: string,
): ConversionEventImportError {
  const error = new ConversionEventImportError("sampleRowRefused", message)
  error.data = { reason, rowCode }
  return error
}

type PreparedSampleRow = Extract<
  Awaited<ReturnType<typeof prepareConversionImportRows>>[number],
  { ok: true }
>["prepared"]

/**
 * The first candidate row the import would accept, else the first row's refusal.
 * Rows are read in memory, then the ones that could be read are matched in one
 * batch (a constant number of queries, not one set per row).
 */
async function pickSampleRow(
  context: ConversionEventImportContext,
  candidates: readonly Record<string, unknown>[],
  columnMap: ConversionImportSampleSettings["columnMap"],
  options: { firstRowNumber: number; timezone: string },
): Promise<PreparedSampleRow> {
  const read = candidates.map((rawRow, index) =>
    extractConversionEventRow(rawRow, columnMap, {
      rowNumber: options.firstRowNumber + index,
      timezone: options.timezone,
    }),
  )
  const results = await prepareConversionImportRows(
    context,
    read.flatMap((extracted) => (extracted.ok ? [extracted.row] : [])),
  )
  for (const result of results) {
    if (result.ok) {
      return result.prepared
    }
  }
  // None passes: report the first row's refusal, from reading or from matching.
  const [first] = read
  const firstMatched = results[0]
  if (first && !first.ok) {
    throw sampleRowRefused(first.reason, first.code, first.error)
  }
  if (firstMatched && !firstMatched.ok) {
    throw sampleRowRefused(
      firstMatched.reason,
      firstMatched.error.code,
      firstMatched.error.message,
    )
  }
  throw new ConversionEventImportError("fileHasNoRows")
}

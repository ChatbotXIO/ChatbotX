import type { ConversionEventImportMeta } from "@chatbotx.io/database/partials"
import type { ConversionImportSampleSettings } from "../meta-conversions/conversion-import-sample-row"
import { sendConversionImportSampleRow } from "../meta-conversions/conversion-import-sample-row"
import { resolveConversionEventImportColumnMap } from "./column-map"
import { importService } from "./service"

/** The import settings a caller sends, as the public route, the browser and the wizard's test row all take them. */
type ImportSettingsRequest = {
  fileId: string
  /** Omitted: the workspace's only connected destination. */
  destinationKey?: string
  /** Omitted: the columns recognised by name. */
  columnMap?: ConversionEventImportMeta["columnMap"]
  /** The event of every row without an event cell. */
  event?: string
  currency?: string
  /** Omitted: the workspace time zone. */
  timezone?: string
  allowDuplicates?: boolean
  /** Omitted: allowed. `false` keeps email / phone from matching contacts (a member without `emailAndPhone`). */
  matchContactsByEmailOrPhone?: boolean
}

/**
 * The settings of the import a request describes: the column map resolved like a
 * real import's (the caller's, else the one recognised by name), and the defaults
 * the import and its sample row share, so the test is of the import about to start.
 */
async function importSettingsOf(
  workspaceId: string,
  request: ImportSettingsRequest,
): Promise<ConversionImportSampleSettings> {
  return {
    columnMap: await resolveConversionEventImportColumnMap({
      workspaceId,
      fileId: request.fileId,
      columnMap: request.columnMap,
    }),
    defaultEventName: request.event,
    defaultCurrency: request.currency,
    timezone: request.timezone,
    allowDuplicates: request.allowDuplicates ?? false,
    matchContactsByEmailOrPhone: request.matchContactsByEmailOrPhone,
  }
}

/**
 * Starts a conversion import: the one operation behind `conversionEvents.startImport`
 * and the browser action. `userId` is the member who started it (null for a token,
 * shown as "API").
 */
export async function startConversionEventImportFromRequest(input: {
  workspaceId: string
  userId: string | null
  request: ImportSettingsRequest & { dryRun?: boolean }
}) {
  const { workspaceId, request } = input
  return await importService.startConversionEventImport({
    workspaceId,
    userId: input.userId,
    fileId: request.fileId,
    destinationKey: request.destinationKey,
    meta: {
      ...(await importSettingsOf(workspaceId, request)),
      dryRun: request.dryRun ?? false,
    },
  })
}

/**
 * Sends one row of an uploaded file to Meta Test events: the one operation behind
 * `conversionEvents.testImportRow` and the wizard's button.
 */
export async function sendConversionImportSampleRowFromRequest(input: {
  workspaceId: string
  request: ImportSettingsRequest & {
    /** Omitted: the first row that passes. */
    rowNumber?: number
    testEventCode: string
  }
}) {
  const { workspaceId, request } = input
  return await sendConversionImportSampleRow({
    workspaceId,
    fileId: request.fileId,
    destinationKey: request.destinationKey,
    rowNumber: request.rowNumber,
    testEventCode: request.testEventCode,
    settings: await importSettingsOf(workspaceId, request),
  })
}

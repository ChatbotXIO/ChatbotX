import { conversionEventImportErrors } from "@chatbotx.io/business/meta-conversions/import-error-table"
import {
  refusalLookup,
  sharedRefusalMessageKey,
  sharedRefusalRows,
} from "./refusals"

/**
 * The reasons starting an import, or sending a sample row of its file, can be
 * refused for, as the seller reads them. The server answers with the stable error `code`; the browser
 * words it itself (invariant 7), so no English from the server reaches the UI.
 */
export const importRefusals = [
  "fileNotFound",
  "fileTypeInvalid",
  "fileHasNoRows",
  "sampleRowNotFound",
  "columnMapInvalid",
  "timezoneInvalid",
  "sampleRowRefused",
  "alreadyRunning",
  "limitReached",
  "testEventCodeInvalid",
  "testEventFailed",
  "destinationNotConnected",
  "rateLimited",
  "generic",
] as const
export type ImportRefusal = (typeof importRefusals)[number]

const refusals = refusalLookup<ImportRefusal>([
  ...sharedRefusalRows,
  [conversionEventImportErrors.fileNotFound.code, "fileNotFound"],
  [conversionEventImportErrors.fileTypeInvalid.code, "fileTypeInvalid"],
  [conversionEventImportErrors.fileHasNoRows.code, "fileHasNoRows"],
  [conversionEventImportErrors.sampleRowNotFound.code, "sampleRowNotFound"],
  [conversionEventImportErrors.columnMapInvalid.code, "columnMapInvalid"],
  [conversionEventImportErrors.timezoneInvalid.code, "timezoneInvalid"],
  [conversionEventImportErrors.sampleRowRefused.code, "sampleRowRefused"],
  [conversionEventImportErrors.alreadyRunning.code, "alreadyRunning"],
  [conversionEventImportErrors.limitReached.code, "limitReached"],
])

/** The refusal an error `code` stands for, or null for an unexpected failure that must be thrown. */
export const importRefusalOf = refusals.of

/** The message of each refusal; a refused sample row names its own reason (`conversions.imports.errorCodes.*`). */
export const importRefusalMessageKey = {
  fileNotFound: "conversions.imports.sample.refusals.fileNotFound",
  fileTypeInvalid: "conversions.imports.sample.refusals.fileTypeInvalid",
  fileHasNoRows: "conversions.imports.sample.refusals.fileHasNoRows",
  sampleRowNotFound: "conversions.imports.sample.refusals.sampleRowNotFound",
  columnMapInvalid: "conversions.imports.sample.refusals.columnMapInvalid",
  timezoneInvalid: "conversions.imports.sample.refusals.timezoneInvalid",
  sampleRowRefused: "conversions.imports.sample.refusals.sampleRowRefused",
  alreadyRunning: "conversions.imports.blockers.destinationBusy",
  limitReached: "conversions.imports.blockers.workspaceBusy",
  testEventCodeInvalid: sharedRefusalMessageKey.testEventCodeInvalid,
  testEventFailed: sharedRefusalMessageKey.testEventFailed,
  destinationNotConnected: sharedRefusalMessageKey.destinationNotConnected,
  rateLimited: sharedRefusalMessageKey.rateLimited,
  generic: "conversions.error.actionFailed",
} as const satisfies Record<ImportRefusal, string>

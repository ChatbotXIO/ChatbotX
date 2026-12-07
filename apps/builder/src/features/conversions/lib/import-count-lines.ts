import type { ConversionEventImportReason } from "@chatbotx.io/database/partials"
import type { ImportErrorRow } from "./import-error-text"
import { IMPORT_REASONS } from "./import-progress"

type ReasonCounts = Partial<Record<ConversionEventImportReason, number>>

/** What a count line is named after: an outcome of the row, or the kind of problem that kept it out. */
export type ImportCountGroup =
  | ConversionEventImportReason
  | "needsEventId"
  | "invalidContact"
  | "invalidTime"

const IMPORT_GROUPS = [
  ...IMPORT_REASONS.filter((reason) => reason !== "invalid"),
  "needsEventId",
  "invalidContact",
  "invalidTime",
  "invalid",
] as const satisfies readonly ImportCountGroup[]

export const importGroupLabelKey = {
  matched: "conversions.imports.reasons.matched",
  offline: "conversions.imports.reasons.offline",
  duplicate: "conversions.imports.reasons.duplicate",
  expired: "conversions.imports.reasons.expired",
  identityNotFound: "conversions.imports.reasons.identityNotFound",
  orderNotFound: "conversions.imports.reasons.orderNotFound",
  needsEventId: "conversions.imports.groups.needsEventId",
  invalidContact: "conversions.imports.groups.invalidContact",
  invalidTime: "conversions.imports.groups.invalidTime",
  invalid: "conversions.imports.reasons.invalid",
} as const satisfies Record<ImportCountGroup, string>

/** The same lines of a preview, where nothing was sent: what would be. */
export const importPreviewGroupLabelKey = {
  ...importGroupLabelKey,
  matched: "conversions.imports.reasons.wouldMatch",
  offline: "conversions.imports.reasons.wouldOffline",
} as const satisfies Record<ImportCountGroup, string>

/**
 * The line each stable row error code (`conversionImportRowCodes`) is counted
 * under. A code the table does not list (a newer server) counts as `invalid`.
 */
export const importGroupByCode: Readonly<Record<string, ImportCountGroup>> = {
  rowNoCustomer: "identityNotFound",
  rowOrderNumberInvalid: "invalid",
  rowEventTimeInvalid: "invalidTime",
  rowIdTooLong: "invalid",
  rowEventNameMissing: "invalid",
  rowEventTimeUnknown: "invalidTime",
  rowRepeatedInFile: "duplicate",
  rowOrderRepeatedInFile: "duplicate",
  customerRequired: "identityNotFound",
  customerAlreadyHashed: "invalidContact",
  customerNotIdentifiable: "identityNotFound",
  emailInvalid: "invalidContact",
  phoneInvalid: "invalidContact",
  eventNotAvailable: "invalid",
  customNameRequired: "invalid",
  eventTooOld: "expired",
  eventInFuture: "invalidTime",
  valueInvalid: "invalid",
  currencyInvalid: "invalid",
  orderIdInvalid: "invalid",
  eventIdentityRequired: "needsEventId",
  orderNotFound: "orderNotFound",
  idempotencyConflict: "duplicate",
  orderEventAlreadySent: "duplicate",
}

/** A row the import stores without a code carries its outcome as the code. */
const isReasonName = (code: string): code is ConversionEventImportReason =>
  IMPORT_REASONS.some((reason) => reason === code)

const importGroupOfError = (error: ImportErrorRow): ImportCountGroup => {
  const { code } = error
  if (code === undefined) {
    return "invalid"
  }
  return importGroupByCode[code] ?? (isReasonName(code) ? code : "invalid")
}

const SENT_GROUPS: readonly ImportCountGroup[] = ["matched", "offline"]

export type ImportCountLine = { group: ImportCountGroup; count: number }

/**
 * How many rows ended in each way. The counts by outcome lump every row the
 * import could not read as `invalid`; when the stored error rows cover all the
 * rows that were not sent (the server keeps up to 50), they are counted by the
 * kind of problem instead, so "needs an event ID" is not called "not a valid
 * event". Past that cap only the outcomes are known, and they are shown as such.
 */
export function importCountLines(
  counts: ReasonCounts,
  errors: readonly ImportErrorRow[],
): ImportCountLine[] {
  const notSent = IMPORT_REASONS.filter(
    (reason) => !SENT_GROUPS.includes(reason),
  ).reduce((total, reason) => total + (counts[reason] ?? 0), 0)
  const sampleIsComplete = errors.length >= notSent
  const byGroup = new Map<ImportCountGroup, number>()
  for (const reason of IMPORT_REASONS) {
    if (SENT_GROUPS.includes(reason) || !sampleIsComplete) {
      byGroup.set(reason, counts[reason] ?? 0)
    }
  }
  if (sampleIsComplete) {
    for (const error of errors) {
      const group = importGroupOfError(error)
      byGroup.set(group, (byGroup.get(group) ?? 0) + 1)
    }
  }
  return IMPORT_GROUPS.map((group) => ({
    group,
    count: byGroup.get(group) ?? 0,
  })).filter(({ count }) => count > 0)
}

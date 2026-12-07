import type {
  ConversionEventImportFailureCode,
  ConversionEventImportReason,
} from "@chatbotx.io/database/partials"
import { DeclaredRequestError, declaredErrorBody } from "../declared-error"
import { metaConversionsErrors } from "./error-table"

/**
 * Declared failures of starting and cancelling a conversion-events import. Each
 * code is a stable contract the API layers map to their error sets; `message`
 * says how to fix it.
 */
export const conversionEventImportErrors = {
  fileNotFound: {
    code: "conversionImportFileNotFound",
    status: 404,
    message: "The uploaded conversion import file was not found.",
  },
  fileTypeInvalid: {
    code: "conversionImportFileTypeInvalid",
    status: 422,
    message: "The file is not a valid conversion import file.",
  },
  timezoneInvalid: {
    code: "conversionImportTimezoneInvalid",
    status: 422,
    message: "Use an IANA timezone such as Asia/Ho_Chi_Minh.",
  },
  columnMapInvalid: {
    code: "conversionImportColumnMapInvalid",
    status: 422,
    message:
      "Map a customer column (PSID, phone or email), the event time, and an event column or a default event.",
  },
  limitReached: {
    code: "conversionImportLimitReached",
    status: 429,
    message: "Too many conversion imports are running. Wait for one to finish.",
  },
  alreadyRunning: {
    code: "conversionImportAlreadyRunning",
    status: 409,
    message: "An import is already running for this destination.",
  },
  fileHasNoRows: {
    code: "conversionImportFileHasNoRows",
    status: 422,
    message: "The file has no data row to test.",
  },
  // `data.reason` is the row's outcome and `data.rowCode` the stable code of
  // why it cannot be sent (the same codes a failed row of the import carries).
  sampleRowRefused: {
    code: "conversionImportSampleRowRefused",
    status: 422,
    message: "The row of the file cannot be sent.",
  },
  sampleRowNotFound: {
    code: "conversionImportSampleRowNotFound",
    status: 422,
    message: "The file has no such data row to test.",
  },
  notFound: {
    code: "conversionImportNotFound",
    status: 404,
    message: "Import not found.",
  },
  notCancellable: {
    code: "conversionImportNotCancellable",
    status: 409,
    message: "This import has already finished.",
  },
} as const satisfies Record<
  string,
  { code: string; status: number; message: string }
>

export type ConversionEventImportErrorKey =
  keyof typeof conversionEventImportErrors

/**
 * Row failures only a file import has (the extractor and the batch raise them):
 * each a stable `code` the UI translates (`conversions.imports.errorCodes.*`),
 * the outcome the row is counted as, and the English `message` the API keeps
 * returning as `reason`.
 */
export const conversionImportRowErrors = {
  noCustomer: {
    code: "rowNoCustomer",
    reason: "identityNotFound",
    message: "The row has no PSID, phone or email.",
  },
  orderNumberInvalid: {
    code: "rowOrderNumberInvalid",
    reason: "invalid",
    message: "The order number must be a whole number such as 1042.",
  },
  idTooLong: {
    code: "rowIdTooLong",
    reason: "invalid",
    message: "The Event ID or Order ID is longer than 1,000 characters.",
  },
  eventTimeInvalid: {
    code: "rowEventTimeInvalid",
    reason: "invalid",
    message:
      "The event time is missing or not a date. Use a form such as 2026-11-20 14:30.",
  },
  eventNameMissing: {
    code: "rowEventNameMissing",
    reason: "invalid",
    message: "This row has no event name.",
  },
  eventTimeUnknown: {
    code: "rowEventTimeUnknown",
    reason: "invalid",
    message:
      "This row has no event time, and its order has no time for this event.",
  },
  repeatedInFile: {
    code: "rowRepeatedInFile",
    reason: "duplicate",
    message: "The same event appears earlier in this file.",
  },
  orderRepeatedInFile: {
    code: "rowOrderRepeatedInFile",
    reason: "duplicate",
    message: "This order's event appears earlier in this file.",
  },
} as const satisfies Record<
  string,
  { code: string; reason: ConversionEventImportReason; message: string }
>

export type ConversionImportRowErrorKey = keyof typeof conversionImportRowErrors

/** The `{ code, message }` of a file-only row failure. */
export const conversionImportRowErrorBody = (
  key: ConversionImportRowErrorKey,
): { code: string; message: string } =>
  declaredErrorBody(conversionImportRowErrors, key)

/** The shared Conversions errors a row can also fail with (customer, event, money, identity, duplicates). */
const rowMetaErrorKeys = [
  "customerRequired",
  "customerAlreadyHashed",
  "customerNotIdentifiable",
  "emailInvalid",
  "phoneInvalid",
  "eventNotAvailable",
  "customNameRequired",
  "eventTooOld",
  "eventInFuture",
  "valueInvalid",
  "currencyInvalid",
  "orderIdInvalid",
  "eventIdentityRequired",
  "orderNotFound",
  "idempotencyConflict",
  "orderEventAlreadySent",
] as const satisfies (keyof typeof metaConversionsErrors)[]

/** Every `code` a failed row of a conversion import can carry: the keys of `conversions.imports.errorCodes`. */
export const conversionImportRowCodes: readonly string[] = [
  ...Object.values(conversionImportRowErrors).map(({ code }) => code),
  ...rowMetaErrorKeys.map((key) => metaConversionsErrors[key].code),
]

/** Why a whole import failed, by failure code: what `prepare` reports. */
export const conversionImportFailures = {
  noDestination: "The import has no destination.",
  destinationGone: "The destination no longer exists.",
  destinationNotConnected:
    metaConversionsErrors.destinationNotConnected.message,
  importTooManyRows:
    "The file has more rows than one import accepts. Split it into smaller files.",
  importFailed: "The import failed. Please try again or contact support.",
} as const satisfies Record<ConversionEventImportFailureCode, string>

export class ConversionEventImportError extends DeclaredRequestError<ConversionEventImportErrorKey> {
  constructor(key: ConversionEventImportErrorKey, message?: string) {
    super(conversionEventImportErrors, key, message)
  }
}

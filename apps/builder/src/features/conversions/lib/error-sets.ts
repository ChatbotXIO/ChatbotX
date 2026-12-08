import {
  conversionEventActionRefusalSchema,
  conversionEventImportErrors,
  conversionsErrors,
  metaConversionsErrors,
} from "@chatbotx.io/business"
import { conversionEventImportReasons } from "@chatbotx.io/database/partials"
import type { ErrorMap } from "@orpc/server"
import { z } from "zod"
import { destinationNotFoundError } from "@/features/meta-conversions/lib/error-sets"
import {
  conversionRangeErrors,
  declareBusinessErrors,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnPeekingImportHeaders,
  possibleIdempotencyErrors,
} from "@/lib/orpc/orpc-error-helper"

const cursorErrors = declareBusinessErrors(conversionsErrors, [
  "invalidCursor",
  "cursorFilterMismatch",
])

/** Overview: a range and a destination filter. */
export const possibleErrorsOnReadingConversionRange = {
  ...possibleErrorsOnListingResource,
  ...conversionRangeErrors,
  ...destinationNotFoundError,
} satisfies ErrorMap

export const possibleErrorsOnListingConversionEvents = {
  ...possibleErrorsOnReadingConversionRange,
  ...cursorErrors,
  ...declareBusinessErrors(conversionsErrors, [
    "searchTooBroad",
    "searchTooShort",
  ]),
} satisfies ErrorMap

export const possibleErrorsOnListingConversionDestinations = {
  ...possibleErrorsOnListingResource,
  ...cursorErrors,
} satisfies ErrorMap

export const possibleErrorsOnFindingConversionDestination = {
  ...possibleErrorsOnFindingResource,
  ...destinationNotFoundError,
} satisfies ErrorMap

const invalidEventId = declareBusinessErrors(conversionsErrors, [
  "invalidEventId",
])

export const possibleErrorsOnFindingConversionEvent = {
  ...possibleErrorsOnFindingResource,
  ...invalidEventId,
  ...declareBusinessErrors(conversionsErrors, ["eventNotFound"]),
} satisfies ErrorMap

/** Why a retry or resend was refused: the stable reason every refusal of them carries. */
const refusalReasonData = z
  .object({ reason: conversionEventActionRefusalSchema })
  .optional()

/** Retry and resend: the event must be a failed or finished Meta event inside its age window. */
export const possibleErrorsOnRetryingConversionEvent = {
  ...possibleErrorsOnFindingResource,
  ...invalidEventId,
  // `notFound` and `destinationNotConnected` are refusals too: they carry the same `reason`.
  [metaConversionsErrors.notFound.code]: {
    message: metaConversionsErrors.notFound.message,
    status: metaConversionsErrors.notFound.status,
    data: refusalReasonData,
  },
  [metaConversionsErrors.destinationNotConnected.code]: {
    message: metaConversionsErrors.destinationNotConnected.message,
    status: metaConversionsErrors.destinationNotConnected.status,
    data: refusalReasonData,
  },
  [metaConversionsErrors.notRetryable.code]: {
    message: metaConversionsErrors.notRetryable.message,
    status: metaConversionsErrors.notRetryable.status,
    // Why the event was refused; `orderEventSentAgain` shares this code.
    data: refusalReasonData,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Whole-request failures of an in-store / offline send; per-event failures are results. */
export const possibleErrorsOnSendingConversionEvents = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(metaConversionsErrors, [
    "destinationRequired",
    "destinationNotFound",
    "destinationNotConnected",
    "testBatchTooLarge",
    "testEventFailed",
    // A check or a test send with an `Idempotency-Key` header.
    "dryRunNotIdempotent",
    "testNotIdempotent",
  ]),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnStartingConversionEventImport = {
  ...possibleErrorsOnPeekingImportHeaders,
  ...declareBusinessErrors(conversionEventImportErrors, [
    "fileNotFound",
    "fileTypeInvalid",
    "timezoneInvalid",
    "columnMapInvalid",
    "limitReached",
    "alreadyRunning",
  ]),
  ...declareBusinessErrors(metaConversionsErrors, [
    "destinationRequired",
    "destinationNotFound",
    "destinationNotConnected",
  ]),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** A sample send of one row of an import's file: the file, the mapping, the row itself, the code and Meta's answer. */
export const possibleErrorsOnTestingConversionEventImportRow = {
  ...possibleErrorsOnPeekingImportHeaders,
  ...declareBusinessErrors(conversionEventImportErrors, [
    "fileNotFound",
    "fileTypeInvalid",
    "timezoneInvalid",
    "columnMapInvalid",
    "fileHasNoRows",
    "sampleRowNotFound",
  ]),
  [conversionEventImportErrors.sampleRowRefused.code]: {
    message: conversionEventImportErrors.sampleRowRefused.message,
    status: conversionEventImportErrors.sampleRowRefused.status,
    // Why the row cannot be sent: its outcome and the stable code of its failure.
    data: z
      .object({
        reason: conversionEventImportReasons,
        rowCode: z.string(),
      })
      .optional(),
  },
  ...declareBusinessErrors(metaConversionsErrors, [
    "destinationRequired",
    "destinationNotFound",
    "destinationNotConnected",
    "testEventCodeInvalid",
    "testEventFailed",
  ]),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnCancellingConversionEventImport = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(conversionEventImportErrors, [
    "notFound",
    "notCancellable",
  ]),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

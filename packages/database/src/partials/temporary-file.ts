import { z } from "zod"

// Who a staged file is delivered to (see `TemporaryFile`). One value per
// feature that stages files; a new feature adds a value and registers its
// destination in the business layer (`TemporaryFileDestinations`).
export const temporaryFilePurposes = z.enum(["metaBusinessAgentKnowledge"])
export type TemporaryFilePurpose = z.infer<typeof temporaryFilePurposes>

// A file ChatbotX stages in object storage and then delivers to a destination.
// `outcomeUnknown` = the destination may have applied the delivery; it is never
// re-sent, only reconciled by asking the destination what it holds. `expired` =
// the upload was never finished.
export const temporaryFileStatuses = z.enum([
  "awaitingUpload",
  "queued",
  "processing",
  "outcomeUnknown",
  "succeeded",
  "failed",
  "expired",
])
export type TemporaryFileStatus = z.infer<typeof temporaryFileStatuses>

// Why a file ended `failed`. A code only: stored as plain `text`, so a new code
// is only an enum value, never a migration.
export const temporaryFileErrorCodes = z.enum([
  "targetUnavailable",
  "retriesExhausted",
  "fileChanged",
  "objectMissing",
  "sizeMismatch",
  "fileTooLarge",
  "contentRejected",
  "accessDenied",
  "notReady",
])
export type TemporaryFileErrorCode = z.infer<typeof temporaryFileErrorCodes>

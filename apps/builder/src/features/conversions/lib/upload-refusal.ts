import { refusalLookup } from "./refusals"

/**
 * The reasons uploading a conversion file, or reading its headers, can be
 * refused for. The server answers with the stable error `code`; the wizard words
 * it itself (invariant 7).
 */
const uploadRefusals = [
  "unsupportedFileType",
  "fileTooLarge",
  "tooManyRows",
  "unreadable",
] as const
export type UploadRefusal = (typeof uploadRefusals)[number]

// The upload check and the header read share these codes (`importHeaderPeekErrorCodes`
// in business is Node-only, so they are not imported into the browser bundle).
const refusals = refusalLookup<UploadRefusal>([
  ["importUnsupportedFileType", "unsupportedFileType"],
  ["importFileTooLarge", "fileTooLarge"],
  ["importTooManyRows", "tooManyRows"],
  ["importUnableToReadHeaders", "unreadable"],
])

/** The refusal an error `code` stands for, or null for an unexpected failure that must be thrown. */
export const uploadRefusalOf = refusals.of

/** What each refusal reads as; `fileTooLarge` takes the limit as `{size}`, `tooManyRows` the cap as `{rows}`. */
export const uploadRefusalMessageKey = {
  unsupportedFileType: "fields.import.unsupportedFileType",
  fileTooLarge: "fields.import.fileTooLarge",
  tooManyRows: "conversions.imports.file.tooManyRows",
  unreadable: "fields.import.unableToReadHeaders",
} as const satisfies Record<UploadRefusal, string>

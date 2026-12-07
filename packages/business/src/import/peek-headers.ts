import {
  type ImportFormat,
  type ImportType,
  importFormats,
  importTypes,
} from "@chatbotx.io/database/partials"
import { uploader } from "@chatbotx.io/filesystem"
import {
  getImportEntry,
  resolveImportFileFormat,
  resolveImportFormatLimits,
  toXlsxLimits,
} from "@chatbotx.io/imports"
import {
  createImportRowParser,
  readCsvHeaders,
  readXlsxHeaders,
  XlsxLimitError,
  type XlsxLimits,
} from "@chatbotx.io/imports/parsers"
import { createByteLimitedStream } from "@chatbotx.io/imports/stream-guard"
import { withCache } from "@chatbotx.io/redis"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { importService } from "./service"

const BYTES_PER_MB = 1024 * 1024
/** Headers are reused from the wizard's peek to the start, keyed by the stored object's identity so a replaced file never hits. */
const PEEKED_HEADERS_TTL_SECONDS = 60 * 60

/**
 * Error codes callers may re-localize; `data.size` carries the limit in MB for
 * `importFileTooLarge` and `data.maxRows` the row cap for `importTooManyRows`.
 */
export const importHeaderPeekErrorCodes = {
  unableToReadHeaders: "importUnableToReadHeaders",
  unsupportedFileType: "importUnsupportedFileType",
  fileTooLarge: "importFileTooLarge",
  tooManyRows: "importTooManyRows",
} as const

const hasErrorMessage = (error: unknown, message: string): boolean => {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current.message === message) {
      return true
    }
  }
  return false
}

/** An XLSX over its row cap; the header read re-wraps the parser's error, keeping it as `cause`. */
const hasRowLimitError = (error: unknown): boolean => {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof XlsxLimitError && current.kind === "rows") {
      return true
    }
  }
  return false
}

const isMissingObjectError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "NoSuchKey" || error.name === "NotFound")

const fileTooLarge = (maxFileSizeMB: number): ChatbotXException => {
  const error = new ChatbotXException(
    `File exceeds the ${maxFileSizeMB} MB import limit`,
    importHeaderPeekErrorCodes.fileTooLarge,
  )
  error.data = { size: maxFileSizeMB }
  return error
}

const tooManyRows = (maxRows: number): ChatbotXException => {
  const error = new ChatbotXException(
    `File exceeds the ${maxRows} row import limit`,
    importHeaderPeekErrorCodes.tooManyRows,
  )
  error.data = { maxRows }
  return error
}

type PeekInput = {
  workspaceId: string
  fileId: string
  /**
   * Require the file to be this import type. A token-scoped caller sets it so
   * a `products` token cannot read the first row of a contacts file (and vice
   * versa); the session UI leaves it out.
   */
  type?: ImportType
}

/**
 * Reads only the header row of an uploaded import file so a caller can build
 * the column mapping before starting the import. The stream is byte-limited, so
 * a mislabeled oversized object is still rejected. A successful read is cached
 * per workspace, file, required type and stored-object identity (ETag; a refusal
 * throws, so it is never cached), so the start does not parse the file the wizard
 * just peeked, yet a file replaced through the still-valid presigned PUT is re-read.
 */
export async function peekImportHeaders(input: PeekInput): Promise<string[]> {
  const file = await importService.findFile({
    workspaceId: input.workspaceId,
    fileId: input.fileId,
  })
  const identity = file
    ? await readObjectIdentity({
        path: file.path,
        workspaceId: input.workspaceId,
        fileId: input.fileId,
      })
    : undefined
  // No file or no object: the uncached read reports the right refusal.
  if (identity === undefined) {
    return await readUploadedFile(input, readHeaders)
  }
  return await withCache(
    `import-headers:${input.workspaceId}:${input.fileId}:${input.type ?? "any"}:${identity}`,
    () => readUploadedFile(input, readHeaders),
    { ttl: PEEKED_HEADERS_TTL_SECONDS },
  )
}

/** The stored object's version marker from a cheap HEAD; undefined while nothing is uploaded yet. */
async function readObjectIdentity(input: {
  path: string
  workspaceId: string
  fileId: string
}): Promise<string | undefined> {
  try {
    const head = await uploader.headObject(input.path)
    return (
      head.ETag ?? `${head.ContentLength}-${head.LastModified?.getTime() ?? ""}`
    )
  } catch (error) {
    if (isMissingObjectError(error)) {
      return
    }
    logger.warn(
      {
        err: error,
        path: input.path,
        workspaceId: input.workspaceId,
        fileId: input.fileId,
      },
      "import header peek headObject failed, falling back to stream",
    )
    return
  }
}

/**
 * Up to `maxRows` data rows of an uploaded file, each as `{header: cell}` (empty
 * for a file with a header and no rows): what a sample send reads. Same file
 * checks and byte limit as `peekImportHeaders`.
 */
export async function peekImportRows(
  input: PeekInput,
  maxRows: number,
): Promise<Record<string, unknown>[]> {
  return await readUploadedFile(input, (format, stream, limits) =>
    readRows(format, stream, limits, maxRows),
  )
}

async function readUploadedFile<T>(
  input: PeekInput,
  read: (
    format: ImportFormat,
    stream: ReturnType<typeof createByteLimitedStream>,
    limits: XlsxLimits,
  ) => Promise<T>,
): Promise<T> {
  const unableToRead = () =>
    new ChatbotXException(
      "Unable to read the file headers",
      importHeaderPeekErrorCodes.unableToReadHeaders,
    )
  const unsupported = () =>
    new ChatbotXException(
      "Unsupported import file type",
      importHeaderPeekErrorCodes.unsupportedFileType,
    )

  const file = await importService.findFile({
    workspaceId: input.workspaceId,
    fileId: input.fileId,
  })
  // A file of another type is reported exactly like a missing one.
  if (!file || (input.type && file.subType !== input.type)) {
    throw unableToRead()
  }
  const importType = importTypes.safeParse(file.subType)
  if (!importType.success) {
    throw unsupported()
  }
  const { config } = getImportEntry(importType.data)
  if (
    file.fileSize &&
    Number(file.fileSize) > config.maxFileSizeMB * BYTES_PER_MB
  ) {
    throw fileTooLarge(config.maxFileSizeMB)
  }
  const format = resolveImportFileFormat(config, file)
  if (!format) {
    throw unsupported()
  }
  // The format's own cap (an XLSX workbook is held whole in memory).
  const formatLimits = resolveImportFormatLimits(config, format)
  const { maxFileSizeMB } = formatLimits
  const maxBytes = maxFileSizeMB * BYTES_PER_MB
  if (file.fileSize && Number(file.fileSize) > maxBytes) {
    throw fileTooLarge(maxFileSizeMB)
  }
  let object: Awaited<ReturnType<typeof uploader.getObjectStream>>
  try {
    object = await uploader.getObjectStream(file.path)
  } catch (error) {
    // Asked for the headers before the bytes were uploaded.
    if (isMissingObjectError(error)) {
      throw unableToRead()
    }
    throw error
  }
  const tooLargeMessage = `File exceeds the ${maxFileSizeMB} MB import limit`
  try {
    // Inside the cleanup block: an oversized object must still release its
    // storage connection.
    if (object.contentLength != null && object.contentLength > maxBytes) {
      throw fileTooLarge(maxFileSizeMB)
    }
    const stream = createByteLimitedStream(object.stream, {
      maxBytes,
      errorMessage: tooLargeMessage,
    })
    // `pipe` forwards neither the source's nor the byte guard's error to the
    // parser, so either would be an unhandled error event leaving the parse
    // waiting forever: route the source's error into the guard and race the
    // parse against the guard's own error.
    object.stream.once("error", (error) => stream.destroy(error))
    const guardError = new Promise<never>((_resolve, reject) => {
      stream.once("error", reject)
    })
    return await Promise.race([
      read(format, stream, toXlsxLimits(formatLimits)),
      guardError,
    ])
  } catch (error) {
    // The byte guard reports an oversized stream as a plain Error; the XLSX
    // parser re-wraps it, keeping the original as `cause`.
    if (hasErrorMessage(error, tooLargeMessage)) {
      throw fileTooLarge(maxFileSizeMB)
    }
    if (hasRowLimitError(error)) {
      throw tooManyRows(formatLimits.maxRows)
    }
    if (error instanceof ChatbotXException) {
      throw error
    }
    // The parser failed on the bytes themselves (corrupt or mislabeled file).
    // Logged because it is also what a parser bug looks like.
    logger.warn(
      { err: error, workspaceId: input.workspaceId, fileId: input.fileId },
      "import header peek failed to parse the file",
    )
    throw unableToRead()
  } finally {
    // Only the first rows are needed; release the storage connection.
    object.stream.destroy()
  }
}

async function readRows(
  format: ImportFormat,
  stream: ReturnType<typeof createByteLimitedStream>,
  limits: XlsxLimits,
  maxRows: number,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  for await (const row of createImportRowParser(format, stream, limits)) {
    rows.push(row)
    if (rows.length >= maxRows) {
      break
    }
  }
  return rows
}

async function readHeaders(
  format: ImportFormat,
  stream: ReturnType<typeof createByteLimitedStream>,
  limits: XlsxLimits,
): Promise<string[]> {
  if (format === importFormats.enum.xlsx) {
    return await readXlsxHeaders(stream, limits)
  }
  if (format === importFormats.enum.csv) {
    const headers = await readCsvHeaders(stream)
    if (headers.length > 0) {
      // A repeated column name maps to one field, as the row parser's keys always did.
      return [...new Set(headers)]
    }
  }
  for await (const row of createImportRowParser(format, stream)) {
    return Object.keys(row)
  }
  throw new ChatbotXException(
    "Unable to read the file headers",
    importHeaderPeekErrorCodes.unableToReadHeaders,
  )
}

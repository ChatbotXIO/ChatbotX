import type { ImportFormat } from "@chatbotx.io/database/partials"
import type { XlsxLimits } from "./parsers/xlsx"
import type { ImportConfig, ImportFormatLimits } from "./types"

/**
 * Conversion-event import caps per file format. CSV is streamed row by row; an
 * XLSX workbook is loaded whole into memory (exceljs), so its caps are lower: a
 * 100,000-row workbook peaks near 1 GB RSS per import against a 4 GB worker
 * heap shared by five concurrent jobs.
 */
export const CONVERSION_EVENT_IMPORT_LIMITS = {
  csv: { maxFileSizeMB: 20, maxRows: 100_000 },
  // About 0.65 KB per row unzipped (100k rows = 65 MB): 40 MB bounds the 20k-row
  // budget with room for wide rows before the workbook is loaded.
  xlsx: { maxFileSizeMB: 10, maxRows: 20_000, maxUncompressedMB: 40 },
} as const satisfies Partial<Record<ImportFormat, ImportFormatLimits>>

/**
 * The caps of one file: the format's own when the type declares them, else the
 * type-wide ones. The one place a row or byte cap is read from, so the parser,
 * the upload check and the worker can never disagree.
 */
export const resolveImportFormatLimits = (
  config: ImportConfig,
  format: ImportFormat,
): ImportFormatLimits =>
  config.limitsByFormat?.[format] ?? {
    maxFileSizeMB: config.maxFileSizeMB,
    maxRows: config.maxRows,
  }

const BYTES_PER_MB = 1024 * 1024

/** The parser limits of one file, from its format's caps: what every XLSX reader is given. */
export const toXlsxLimits = (limits: ImportFormatLimits): XlsxLimits => ({
  maxRows: limits.maxRows,
  maxCompressedBytes: limits.maxFileSizeMB * BYTES_PER_MB,
  maxUncompressedBytes:
    limits.maxUncompressedMB === undefined
      ? undefined
      : limits.maxUncompressedMB * BYTES_PER_MB,
})

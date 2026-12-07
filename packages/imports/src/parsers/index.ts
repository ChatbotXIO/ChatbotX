import type { Readable } from "node:stream"
import type { ImportFormat } from "@chatbotx.io/database/partials"
import { createImportCsvParser } from "./csv"
import { createImportXlsxParser, type XlsxLimits } from "./xlsx"

export type ImportRowIterable = AsyncIterable<Record<string, unknown>>

export const createImportRowParser = (
  format: ImportFormat,
  stream: Readable,
  /** Row and byte caps of the file; only the XLSX reader needs them (a CSV is streamed). */
  limits?: XlsxLimits,
): ImportRowIterable => {
  switch (format) {
    case "csv":
      return createImportCsvParser(stream) as ImportRowIterable
    case "xlsx":
      return createImportXlsxParser(stream, limits)
    case "xls":
      throw new Error(
        "Legacy .xls files are not supported. Save the workbook as .xlsx and try again.",
      )
    case "json":
      // Flow import is a single JSON document, not row data — it is handled
      // by apps/worker/src/default/handlers/imports/flow-import.ts and never
      // reaches this row-oriented parser.
      throw new Error(
        "JSON imports are not row-parsed; use the flow import handler",
      )
    default: {
      const exhaustive: never = format
      throw new Error(`Unknown import format: ${exhaustive as string}`)
    }
  }
}

export * from "./cell"
export {
  createImportCsvParser,
  IMPORT_CSV_PARSE_OPTIONS,
  type ImportCsvRow,
  readCsvHeaders,
} from "./csv"
export { extractCsvHeaders, parseCsvLine } from "./headers"
export {
  detectDelimiter,
  readTabularFile,
  type TabularFile,
  TabularFileError,
  type TabularFormat,
} from "./tabular"
export {
  assertXlsxArchiveWithinLimits,
  createImportXlsxParser,
  readXlsxHeaders,
  readXlsxRows,
  toImportCellValue,
  XlsxLimitError,
  type XlsxLimits,
} from "./xlsx"

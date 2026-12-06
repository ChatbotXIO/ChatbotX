import type { Readable } from "node:stream"
import { parse } from "csv-parse"

export type ImportCsvRow = Record<string, string>

export const IMPORT_CSV_PARSE_OPTIONS = {
  columns: true,
  skip_empty_lines: true,
  trim: true,
  bom: true,
} as const

export const createImportCsvParser = (stream: Readable) =>
  stream.pipe(parse(IMPORT_CSV_PARSE_OPTIONS))

/** Reads the CSV header row even when the upload contains no data rows. */
export const readCsvHeaders = (stream: Readable): Promise<string[]> =>
  new Promise((resolve, reject) => {
    const parser = parse({
      bom: true,
      skip_empty_lines: true,
      trim: true,
      to: 1,
    })
    parser.once("error", reject)
    parser.once("data", (row: string[]) => resolve(row))
    parser.once("end", () => resolve([]))
    stream.pipe(parser)
  })

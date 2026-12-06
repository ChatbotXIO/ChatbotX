import { downloadTextFile } from "./download-file"
import type { ImportErrorRow } from "./import-error-text"

const EXTENSION = /\.[^.]+$/
/** A spreadsheet reads a cell starting with one of these as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/
/** Makes Excel open the file as UTF-8, so a Vietnamese or Japanese reason is not garbled. */
const UTF8_BOM = "﻿"

/** A quoted CSV cell, with a leading `'` when a spreadsheet would run it as a formula (CSV injection). */
export const csvCell = (cell: string): string => {
  const safe = FORMULA_START.test(cell) ? `'${cell}` : cell
  return `"${safe.replaceAll('"', '""')}"`
}

/**
 * The rows the server kept as examples of what went wrong (up to 50), as a CSV
 * the seller can open next to the file: the row, the stable code, and the reason
 * in the member's language (the same text the list shows).
 */
export function downloadErrorSample(
  fileName: string,
  errors: readonly ImportErrorRow[],
  describe: (error: ImportErrorRow) => string,
): void {
  const lines = errors.map(
    (error) =>
      `${error.row ?? ""},${csvCell(error.code ?? "")},${csvCell(describe(error))}`,
  )
  downloadTextFile({
    fileName: `${fileName.replace(EXTENSION, "")}-errors.csv`,
    mimeType: "text/csv;charset=utf-8",
    content: `${UTF8_BOM}row,code,reason\n${lines.join("\n")}\n`,
  })
}

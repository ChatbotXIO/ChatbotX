import type {
  ContactImportColumnMap,
  ConversionEventImportColumnMap,
  ProductImportColumnMap,
} from "@chatbotx.io/database/partials"
import {
  matchContactImportHeaders,
  matchConversionEventImportHeaders,
  matchProductImportHeaders,
} from "@chatbotx.io/imports"
import { validationException } from "../errors"
import { ConversionEventImportError } from "../meta-conversions/import-error-table"
import { peekImportHeaders } from "./peek-headers"

/**
 * The column map the builder's import dialogs pre-fill, from the same header
 * matchers, so an API caller can send it back as is instead of mapping every
 * column by hand.
 */
export const suggestContactImportColumnMap = (
  headers: readonly string[],
): Partial<ContactImportColumnMap> => matchContactImportHeaders(headers)

export const suggestProductImportColumnMap = (
  headers: readonly string[],
): Partial<ProductImportColumnMap> => matchProductImportHeaders(headers)

export const suggestConversionEventImportColumnMap = (
  headers: readonly string[],
): ConversionEventImportColumnMap => matchConversionEventImportHeaders(headers)

/**
 * The caller's product column map, or the suggested one read from the
 * uploaded file when none was sent. A file whose name column cannot be
 * recognised is a 422 listing its headers.
 */
export async function resolveProductImportColumnMap(input: {
  workspaceId: string
  fileId: string
  columnMap?: ProductImportColumnMap
}): Promise<ProductImportColumnMap> {
  if (input.columnMap) {
    return input.columnMap
  }
  const headers = await peekImportHeaders({
    workspaceId: input.workspaceId,
    fileId: input.fileId,
    type: "products",
  })
  const { name, ...rest } = suggestProductImportColumnMap(headers)
  if (!name) {
    throw validationException(
      "columnMap",
      `No column was recognised as the product name (file headers: ${headers.join(", ")}). Send columnMap.`,
    )
  }
  return { name, ...rest }
}

/**
 * The caller's conversion-events column map, or the one recognised from the
 * uploaded file's headers when none was sent. The headers are read either way:
 * a map naming a column the file does not have is refused here (the import
 * would read every row as empty), and an XLSX over its row cap is refused before
 * any run starts. Whether the map is enough to import is
 * `startConversionEventImport`'s single check.
 */
export async function resolveConversionEventImportColumnMap(input: {
  workspaceId: string
  fileId: string
  columnMap?: ConversionEventImportColumnMap
}): Promise<ConversionEventImportColumnMap> {
  const headers = await peekImportHeaders({
    workspaceId: input.workspaceId,
    fileId: input.fileId,
    type: "conversionEvents",
  })
  if (!input.columnMap) {
    return suggestConversionEventImportColumnMap(headers)
  }
  const present = new Set(headers)
  const missing = [
    ...new Set(
      Object.values(input.columnMap).filter((column) => !present.has(column)),
    ),
  ]
  if (missing.length > 0) {
    throw new ConversionEventImportError(
      "columnMapInvalid",
      `The columnMap names columns the file does not have: ${missing.join(", ")}.`,
    )
  }
  return input.columnMap
}

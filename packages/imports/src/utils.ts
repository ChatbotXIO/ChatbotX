import type { ImportFormat } from "@chatbotx.io/database/partials"

const MIME_TO_FORMAT: Record<string, ImportFormat> = {
  "text/csv": "csv",
  "application/csv": "csv",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
}

const EXTENSION_TO_FORMAT: Record<string, ImportFormat> = {
  csv: "csv",
  xlsx: "xlsx",
  xls: "xls",
}

export const replaceTemplate = (
  template: string,
  params: Record<string, string>,
): string =>
  Object.entries(params).reduce(
    (path, [key, value]) => path.replace(`:${key}`, value),
    template,
  )

export const inferImportFormat = (input: {
  mimeType?: string | null
  fileName?: string | null
}): ImportFormat | null => {
  if (input.mimeType) {
    const fromMime = MIME_TO_FORMAT[input.mimeType.toLowerCase()]
    if (fromMime) {
      return fromMime
    }
  }
  if (input.fileName) {
    const dot = input.fileName.lastIndexOf(".")
    if (dot >= 0) {
      const ext = input.fileName.slice(dot + 1).toLowerCase()
      const fromExt = EXTENSION_TO_FORMAT[ext]
      if (fromExt) {
        return fromExt
      }
    }
  }
  return null
}

const DIACRITICS = /[\u0300-\u036f]/g
const D_WITH_STROKE = /đ/gi
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu
const NOT_LATIN_OR_DIGIT = /[^a-z0-9]/g

/** Case, accents and the Vietnamese đ folded away; what is kept afterwards is the caller's `drop` rule. */
const foldHeader = (raw: string, drop: RegExp): string =>
  raw
    .normalize("NFD")
    .replace(DIACRITICS, "")
    .replace(D_WITH_STROKE, "d")
    .toLowerCase()
    .replace(drop, "")

/**
 * What a file's column header is compared as, by every header matcher: case,
 * accents, spaces and punctuation never matter; the letters and digits of every
 * script are kept (so a header in Arabic, Hebrew or Japanese keeps its text).
 */
export const normalizeImportHeader = (raw: string): string =>
  foldHeader(raw, NOT_LETTER_OR_DIGIT)

/**
 * The same, keeping only `a-z` and digits: a header that mixes a script with
 * Latin words (`日本語name`) still reads as its Latin part. The product matcher
 * accepts either form, so a file that matched before keeps matching.
 */
export const normalizeLatinImportHeader = (raw: string): string =>
  foldHeader(raw, NOT_LATIN_OR_DIGIT)

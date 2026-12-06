import type { ImportFormat, ImportType } from "@chatbotx.io/database/partials"

export type BuildPathInput = {
  workspaceId: string
  fileName: string
}

export type ImportHandlerByType = {
  [T in ImportType]: {
    buildPath: (input: BuildPathInput, entry: ImportEntry<ImportType>) => string
  }
}

export type ImportHandler<T extends ImportType = ImportType> =
  ImportHandlerByType[T]

export type ImportFormatLimits = {
  maxFileSizeMB: number
  maxRows: number
  /**
   * XLSX only: the most the workbook may expand to, checked from the archive
   * directory BEFORE it is loaded (a small zip can still hold a huge sheet).
   * Absent: the parser's own default.
   */
  maxUncompressedMB?: number
}

export type ImportConfig = {
  type: ImportType
  acceptedFormats: readonly ImportFormat[]
  acceptedMimeTypes: readonly string[]
  acceptedExtensions: Record<string, string[]>
  /** Type-wide caps; `limitsByFormat` overrides them per file format. */
  maxFileSizeMB: number
  maxRows: number
  limitsByFormat?: Partial<Record<ImportFormat, ImportFormatLimits>>
  paths: {
    storageUrl: string
  }
}

export type ImportEntry<T extends ImportType = ImportType> = {
  config: ImportConfig
  handler: ImportHandler<T>
}

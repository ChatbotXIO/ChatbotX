import type { FILE_UPLOAD_ERROR_CODES } from "@chatbotx.io/business/meta-business-agent/constants"
import {
  KNOWLEDGE_FILE_EXTENSIONS,
  MAX_KNOWLEDGE_FILE_BYTES,
} from "@chatbotx.io/integration-meta-business-agent/constants"
import type { z } from "zod"
import type { listFilesResponse } from "../schema/knowledge-sources"

export type FileRow = z.infer<typeof listFilesResponse>["files"][number]
type FileRowStatus = FileRow["status"]

export const FILE_EXTENSIONS_LABEL = KNOWLEDGE_FILE_EXTENSIONS.map(
  (extension) => `.${extension}`,
).join(" ")
export const FILE_ACCEPT = FILE_EXTENSIONS_LABEL.replaceAll(" ", ",")
export const MAX_FILE_MB = Math.round(MAX_KNOWLEDGE_FILE_BYTES / 1_000_000)

/** One plain-language message per reason an upload failed, saying what to do next. */
export const FILE_ERROR_KEYS = {
  targetUnavailable: "metaBusinessAgent.files.errors.targetUnavailable",
  retriesExhausted: "metaBusinessAgent.files.errors.retriesExhausted",
  fileChanged: "metaBusinessAgent.files.errors.fileChanged",
  expired: "metaBusinessAgent.files.errors.expired",
  objectMissing: "metaBusinessAgent.files.errors.objectMissing",
  sizeMismatch: "metaBusinessAgent.files.errors.sizeMismatch",
  fileTooLarge: "metaBusinessAgent.files.errors.fileTooLarge",
  contentRejected: "metaBusinessAgent.files.errors.contentRejected",
  accessDenied: "metaBusinessAgent.files.errors.accessDenied",
  notReady: "metaBusinessAgent.files.errors.notReady",
} as const satisfies Record<(typeof FILE_UPLOAD_ERROR_CODES)[number], string>

type RowDisplay = {
  /** `isStale`: polling gave up while the file was still being sent. */
  labelKey: (row: FileRow, isStale: boolean) => string
  toneClass: string
}

const SUCCESS_TONE = "text-emerald-700 dark:text-emerald-400"
const WARNING_TONE = "text-amber-700 dark:text-amber-400"

export const FILE_ROW_DISPLAY = {
  added: {
    labelKey: (row) =>
      row.source === "other"
        ? "metaBusinessAgent.files.addedOutside"
        : "metaBusinessAgent.files.added",
    toneClass: SUCCESS_TONE,
  },
  uploading: {
    labelKey: (_row, isStale) =>
      isStale
        ? "metaBusinessAgent.files.sendingStale"
        : "metaBusinessAgent.files.sending",
    toneClass: WARNING_TONE,
  },
  outcomeUnknown: {
    labelKey: () => "metaBusinessAgent.files.notSure",
    toneClass: WARNING_TONE,
  },
  failed: {
    labelKey: (row) =>
      row.errorCode
        ? FILE_ERROR_KEYS[row.errorCode]
        : "metaBusinessAgent.files.errors.unknown",
    toneClass: "text-destructive",
  },
} as const satisfies Record<FileRowStatus, RowDisplay>

export const isFileSending = (row: FileRow): boolean =>
  row.status === "uploading"

export type FileRejectionKey = "unsupportedType" | "tooLarge"

export const FILE_REJECTION_KEYS = {
  unsupportedType: "metaBusinessAgent.files.errors.unsupportedType",
  tooLarge: "metaBusinessAgent.files.errors.tooLarge",
} as const satisfies Record<FileRejectionKey, string>

/** The only client checks: the extension and the size. The server checks the rest. */
export const rejectionForFile = (file: File): FileRejectionKey | null => {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? ""
  if (!KNOWLEDGE_FILE_EXTENSIONS.some((allowed) => allowed === extension)) {
    return "unsupportedType"
  }
  return file.size > MAX_KNOWLEDGE_FILE_BYTES ? "tooLarge" : null
}

export class UploadAbortedError extends Error {}
export class UploadTransferError extends Error {}

/**
 * Sends the file bytes to the presigned storage URL with a plain PUT (no extra
 * headers). XMLHttpRequest, not fetch, because only it reports upload progress.
 * Aborting through `signal` rejects with `UploadAbortedError`.
 */
export const putFileWithProgress = (
  uploadUrl: string,
  file: File,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new UploadAbortedError())
      return
    }
    const request = new XMLHttpRequest()
    request.open("PUT", uploadUrl)
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve()
      } else {
        reject(new UploadTransferError())
      }
    }
    request.onerror = () => reject(new UploadTransferError())
    request.onabort = () => reject(new UploadAbortedError())
    signal.addEventListener("abort", () => request.abort(), { once: true })
    request.send(file)
  })

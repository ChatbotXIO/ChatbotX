import type { TemporaryFileStatus } from "@chatbotx.io/database/partials"
import { temporaryFileRepository } from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import type { KnowledgeFile } from "@chatbotx.io/integration-meta-business-agent"
import { validationException } from "../errors"
import {
  checkTemporaryFile,
  completeTemporaryFile,
  createTemporaryFile,
  type EnqueueTemporaryFile,
  findOwnedTemporaryFile,
  settleDeliveredTemporaryFile,
  temporaryFileService,
} from "../temporary-file"
import type {
  FILE_ROW_STATUSES,
  FILE_UPLOAD_ERROR_CODES,
  FILE_UPLOAD_STATUSES,
} from "./constants"
import {
  createMetaBusinessAgentKnowledgeIntake,
  deliveredIdsIn,
  KNOWLEDGE_FILE_PURPOSE,
} from "./knowledge-file-destination"
import {
  type KnowledgeFileMetadata,
  knowledgeFileMetadataSchema,
} from "./knowledge-file-metadata"
import { deleteIfPresent } from "./knowledge-write"
import {
  callMeta,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runLockedWrite,
} from "./runtime"

// --------------------------------------------------------------------- Files

const knowledgeIntake = (request: MetaBusinessAgentRequest) =>
  createMetaBusinessAgentKnowledgeIntake(request.gateway)

/** The newest rows read when joining Meta's file list with ours. */
const UPLOAD_ROWS_READ_LIMIT = 500

export type FileUploadStatus = (typeof FILE_UPLOAD_STATUSES)[number]
export type FileUploadErrorCode = (typeof FILE_UPLOAD_ERROR_CODES)[number]

export type FileUploadState = {
  uploadId: string
  status: FileUploadStatus
  fileId: string | null
  errorCode: FileUploadErrorCode | null
}

export type CreateFileUploadInput = {
  fileName: string
  sizeBytes: number
  /** The member who uploads; absent for an API token. */
  createdByUserId?: string | null
}

export type CreatedFileUpload = {
  uploadId: string
  uploadUrl: string
  expiresAt: Date
  maxBytes: number
}

export type FileRowStatus = (typeof FILE_ROW_STATUSES)[number]

export type KnowledgeFileRow = {
  /** Meta's id; `null` while the upload has not reached Meta. */
  id: string | null
  /** Our upload record, when ChatbotX uploaded the file. */
  uploadId: string | null
  name: string
  source: "chatbotx" | "other"
  status: FileRowStatus
  errorCode: FileUploadErrorCode | null
}

/** The stored states the public API reports under the same names as before: `succeeded` is `completed`, `expired` is `failed` with code `expired`. */
const PUBLIC_STATUS_BY_STORED: Record<TemporaryFileStatus, FileUploadStatus> = {
  awaitingUpload: "awaitingUpload",
  queued: "queued",
  processing: "processing",
  outcomeUnknown: "outcomeUnknown",
  succeeded: "completed",
  failed: "failed",
  expired: "failed",
}

const publicErrorCode = (
  row: TemporaryFileModel,
): FileUploadErrorCode | null =>
  row.status === "expired" ? "expired" : row.errorCode

const ROW_STATUS_BY_STORED: Record<
  Exclude<TemporaryFileStatus, "succeeded">,
  FileRowStatus
> = {
  awaitingUpload: "uploading",
  queued: "uploading",
  processing: "uploading",
  outcomeUnknown: "outcomeUnknown",
  failed: "failed",
  expired: "failed",
}

const toFileUploadState = (row: TemporaryFileModel): FileUploadState => ({
  uploadId: row.id,
  status: PUBLIC_STATUS_BY_STORED[row.status],
  fileId: row.externalId,
  errorCode: publicErrorCode(row),
})

const parseMetadata = (row: TemporaryFileModel): KnowledgeFileMetadata =>
  knowledgeFileMetadataSchema.parse(row.metadata)

/** Starts an upload of a knowledge file; the generic flow validates and presigns. */
const createFileUpload = async (
  request: MetaBusinessAgentRequest,
  input: CreateFileUploadInput,
): Promise<CreatedFileUpload> => {
  const created = await createTemporaryFile(
    knowledgeIntake(request),
    request,
    { fileName: input.fileName, sizeBytes: input.sizeBytes },
    input.createdByUserId ?? null,
  )
  return {
    uploadId: created.id,
    uploadUrl: created.uploadUrl,
    expiresAt: created.expiresAt,
    maxBytes: created.maxBytes,
  }
}

const completeFileUpload = async (
  request: MetaBusinessAgentRequest,
  uploadId: string,
  enqueue: EnqueueTemporaryFile,
): Promise<FileUploadState> =>
  toFileUploadState(
    await completeTemporaryFile(
      knowledgeIntake(request),
      request,
      uploadId,
      enqueue,
    ),
  )

const getFileUpload = async (
  request: MetaBusinessAgentRequest,
  uploadId: string,
): Promise<FileUploadState> =>
  toFileUploadState(
    await findOwnedTemporaryFile(knowledgeIntake(request), request, uploadId),
  )

const checkFileUpload = async (
  request: MetaBusinessAgentRequest,
  uploadId: string,
): Promise<FileUploadState> =>
  toFileUploadState(
    await checkTemporaryFile(knowledgeIntake(request), request, uploadId),
  )

const toUploadedRow = (
  meta: KnowledgeFile,
  upload: TemporaryFileModel | undefined,
): KnowledgeFileRow => ({
  id: meta.id,
  uploadId: upload?.id ?? null,
  name: upload?.originalFileName ?? meta.file_name,
  source: upload ? "chatbotx" : "other",
  status: "added",
  errorCode: null,
})

const toPendingRow = (
  upload: TemporaryFileModel,
  status: FileRowStatus,
): KnowledgeFileRow => ({
  id: null,
  uploadId: upload.id,
  name: upload.originalFileName,
  source: "chatbotx",
  status,
  errorCode: publicErrorCode(upload),
})

/**
 * An `outcomeUnknown` upload whose name Meta now lists exactly once did reach
 * Meta: it is settled with the same compare-and-set as a reconcile, so the list
 * shows it as added rather than unknown.
 */
const settleListedUnknownOutcomes = async (
  request: MetaBusinessAgentRequest,
  files: KnowledgeFile[],
  uploads: TemporaryFileModel[],
): Promise<void> => {
  for (const upload of uploads) {
    if (upload.status !== "outcomeUnknown" || !upload.destinationName) {
      continue
    }
    await settleDeliveredTemporaryFile(
      knowledgeIntake(request),
      upload,
      deliveredIdsIn(files, upload.destinationName),
    )
  }
}

/**
 * Meta's files joined with our upload rows by destination name. "Added" only
 * means Meta returned an id (Meta documents no processing state). A succeeded
 * row whose Meta file is gone was removed elsewhere: it is marked removed here so
 * the retention sweep can delete it.
 */
const listFiles = async (
  request: MetaBusinessAgentRequest,
): Promise<KnowledgeFileRow[]> => {
  const target = await requireTarget(request)
  // An upload completed after the Meta list was requested is missing from it
  // only because the list is older: it is not "removed elsewhere".
  const listedAt = new Date()
  const [files, uploads] = await Promise.all([
    callMeta("read", () => request.gateway.listFiles(target)),
    temporaryFileRepository.listByInbox({
      purpose: KNOWLEDGE_FILE_PURPOSE,
      workspaceId: request.workspaceId,
      inboxId: request.inboxId,
      limit: UPLOAD_ROWS_READ_LIMIT,
    }),
  ])
  const { policy } = knowledgeIntake(request)
  const uploadByName = new Map(
    uploads.map((upload) => [upload.destinationName, upload]),
  )
  const metaNames = new Set(files.map((file) => file.file_name))
  await settleListedUnknownOutcomes(request, files, uploads)
  const rows = files.map((file) =>
    toUploadedRow(file, uploadByName.get(file.file_name)),
  )
  for (const upload of uploads) {
    if (upload.destinationName && metaNames.has(upload.destinationName)) {
      continue
    }
    if (upload.status === "succeeded") {
      if (
        upload.deleteAfterAt === null &&
        upload.finishedAt !== null &&
        upload.finishedAt < listedAt
      ) {
        await temporaryFileService.markRemoved(upload, policy)
      }
      continue
    }
    // A failed upload the owner dismissed is no longer listed; the sweep cleans it up.
    if (parseMetadata(upload).dismissedAt) {
      continue
    }
    rows.push(toPendingRow(upload, ROW_STATUS_BY_STORED[upload.status]))
  }
  return rows
}

/**
 * Hides an upload that failed before Meta got a file, so the owner can clear it
 * from the list. Only a terminal `failed` row without a Meta file qualifies:
 * nothing exists at Meta to delete. The row is marked removed and the retention
 * sweep deletes its stored object and then the row, as for any failed upload.
 */
const dismissFileUpload = async (
  request: MetaBusinessAgentRequest,
  uploadId: string,
): Promise<void> => {
  const row = await findOwnedTemporaryFile(
    knowledgeIntake(request),
    request,
    uploadId,
  )
  if (
    (row.status !== "failed" && row.status !== "expired") ||
    row.externalId !== null
  ) {
    throw validationException(
      "uploadId",
      "Only an upload that failed before reaching Meta can be dismissed",
    )
  }
  const dismissed: KnowledgeFileMetadata = {
    version: 1,
    dismissedAt: new Date().toISOString(),
  }
  await temporaryFileService.markRemoved(
    row,
    knowledgeIntake(request).policy,
    dismissed,
  )
}

/** Deletes the Meta file (a 404 is done) and marks our row; its storage is cleaned by the sweep. */
const removeFile = async (
  request: MetaBusinessAgentRequest,
  fileId: string,
): Promise<void> => {
  const target = await requireTarget(request)
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.knowledge(request.inboxId),
      "write",
      async () => {
        await deleteIfPresent(() => request.gateway.deleteFile(target, fileId))
        const upload = await temporaryFileRepository.findByExternalId({
          purpose: KNOWLEDGE_FILE_PURPOSE,
          workspaceId: request.workspaceId,
          inboxId: request.inboxId,
          externalId: fileId,
        })
        if (upload) {
          await temporaryFileService.markRemoved(
            upload,
            knowledgeIntake(request).policy,
          )
        }
      },
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

/** The files ChatbotX uploads to the agent's knowledge base. */
export const metaBusinessAgentKnowledgeFileOperations = {
  listFiles,
  createFileUpload,
  completeFileUpload,
  getFileUpload,
  checkFileUpload,
  dismissFileUpload,
  removeFile,
}

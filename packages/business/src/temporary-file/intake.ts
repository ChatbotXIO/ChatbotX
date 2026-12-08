import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import type { TemporaryFileErrorCode } from "@chatbotx.io/database/partials"
import {
  temporaryFileRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import { distributedLock, isLockAcquisitionError } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import {
  validationException,
  workspaceDeletionStartedException,
} from "../errors"
import { logger } from "../logger"
import type {
  TemporaryFileInput,
  TemporaryFileIntake,
  TemporaryFileScope,
} from "./destination"
import type { EnqueueTemporaryFile } from "./job"
import { temporaryFileJobId } from "./job"
import { TEMPORARY_FILE_LOCKS } from "./locks"
import { temporaryFileService } from "./service"
import { buildTemporaryFileStoragePath } from "./storage-path"
import { queuedPatch, versionOf } from "./transitions"

/** How long the PUT URL from `Uploader.getPresignedUpload` works (it signs five minutes). */
const PRESIGN_TTL_MS = 5 * 60 * 1000

type CreatedTemporaryFile = {
  id: string
  uploadUrl: string
  expiresAt: Date
  maxBytes: number
}

/**
 * The inbox a file of this destination belongs to: required for an inbox-scoped
 * purpose (a missing one is "not found"), `null` for a workspace-scoped one.
 */
const ownerInboxId = (
  destination: TemporaryFileIntake,
  scope: TemporaryFileScope,
): string | null => {
  if (destination.ownerScope === "workspace") {
    return null
  }
  if (!scope.inboxId) {
    throw destination.errors.notFound()
  }
  return scope.inboxId
}

/** The row and the owner's target; a foreign or unknown id, or one of another purpose, is "not found". */
export const findOwnedTemporaryFileWithTarget = async <TTarget>(
  destination: TemporaryFileIntake<TTarget>,
  scope: TemporaryFileScope,
  fileId: string,
): Promise<{ file: TemporaryFileModel; target: TTarget }> => {
  const inboxId = ownerInboxId(destination, scope)
  const target = await destination.requireTarget(scope)
  const file = await temporaryFileRepository.findById({
    id: fileId,
    workspaceId: scope.workspaceId,
    inboxId: inboxId ?? undefined,
  })
  if (file?.purpose !== destination.purpose) {
    throw destination.errors.notFound()
  }
  return { file, target }
}

export const findOwnedTemporaryFile = async (
  destination: TemporaryFileIntake,
  scope: TemporaryFileScope,
  fileId: string,
): Promise<TemporaryFileModel> =>
  (await findOwnedTemporaryFileWithTarget(destination, scope, fileId)).file

/** The row after a CAS that may have lost: the winner's row is read back. */
export const rereadTemporaryFile = async (
  row: TemporaryFileModel,
): Promise<TemporaryFileModel> =>
  (await temporaryFileRepository.findById({
    id: row.id,
    workspaceId: row.workspaceId,
  })) ?? row

/**
 * Admission, the purge fence and the insert in one transaction, under a
 * per-workspace lock so two creates cannot both pass the same count.
 */
const admitFile = async (
  destination: TemporaryFileIntake,
  scope: TemporaryFileScope,
  row: Parameters<typeof temporaryFileRepository.insertAwaiting>[0],
): Promise<void> => {
  const lock = TEMPORARY_FILE_LOCKS.admission(scope.workspaceId)
  try {
    await distributedLock.runExclusive({
      ...lock,
      fn: () =>
        db.transaction(async (tx: DatabaseClient) => {
          if (
            !(await workspaceRepository.lockWorkspaceForChildWrite(
              { workspaceId: scope.workspaceId },
              tx,
            ))
          ) {
            throw workspaceDeletionStartedException()
          }
          const counts = await temporaryFileRepository.countUnfinished(
            {
              purpose: destination.purpose,
              workspaceId: scope.workspaceId,
              inboxId: row.inboxId ?? undefined,
            },
            tx,
          )
          if (
            counts.inbox >= destination.limits.perInbox ||
            counts.workspace >= destination.limits.perWorkspace
          ) {
            throw destination.errors.tooManyFiles()
          }
          await temporaryFileRepository.insertAwaiting(row, tx)
        }),
    })
  } catch (error) {
    if (isLockAcquisitionError(error, lock.key)) {
      throw destination.errors.busy()
    }
    throw error
  }
}

/**
 * Starts a staged file: validates the declared file, records the row and
 * returns a presigned PUT URL for a path derived here, never taken from the
 * client. The row's deadlines come from the destination's policy.
 */
export const createTemporaryFile = async <TTarget>(
  destination: TemporaryFileIntake<TTarget>,
  scope: TemporaryFileScope,
  input: TemporaryFileInput,
  createdByUserId: string | null,
): Promise<CreatedTemporaryFile> => {
  const inboxId = ownerInboxId(destination, scope)
  const target = await destination.requireTarget(scope)
  const { destinationName, mimeType } = destination.validate(input)
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1) {
    throw validationException("sizeBytes", "The file is empty")
  }
  if (input.sizeBytes > destination.maxBytes) {
    throw destination.errors.fileTooLarge(destination.maxBytes)
  }
  const id = createId()
  const storagePath = buildTemporaryFileStoragePath({
    workspaceId: scope.workspaceId,
    purpose: destination.purpose,
    inboxId,
    fileId: id,
  })
  const { policy } = destination
  const now = Date.now()
  const expiresAt = new Date(now + PRESIGN_TTL_MS)
  const uploadUrl = await uploader.getPresignedUpload(storagePath)
  await admitFile(destination, scope, {
    id,
    workspaceId: scope.workspaceId,
    inboxId,
    createdByUserId,
    purpose: destination.purpose,
    storagePath,
    originalFileName: input.fileName.trim(),
    mimeType,
    sizeBytes: String(input.sizeBytes),
    presignExpiresAt: expiresAt,
    storageFinalizeAfter: new Date(expiresAt.getTime() + policy.latePutGuardMs),
    nextActionAt: new Date(now + policy.uploadAllowanceMs),
    destinationScopeKey: destination.scopeKey(target),
    destinationName,
  })
  return { id, uploadUrl, expiresAt, maxBytes: destination.maxBytes }
}

type StoredObjectVerdict =
  | { kind: "accepted"; eTag: string }
  | { kind: "rejected"; errorCode: TemporaryFileErrorCode }

const isObjectMissing = (error: unknown): boolean => {
  const { name, $metadata } = (error ?? {}) as {
    name?: unknown
    $metadata?: { httpStatusCode?: number }
  }
  return name === "NotFound" || $metadata?.httpStatusCode === 404
}

/** `headObject` is the only trusted size: the object must exist, fit the destination's limit and match what was declared. */
const verifyStoredObject = async (
  destination: TemporaryFileIntake,
  row: TemporaryFileModel,
): Promise<StoredObjectVerdict> => {
  let head: Awaited<ReturnType<typeof uploader.headObject>>
  try {
    head = await uploader.headObject(row.storagePath)
  } catch (error) {
    if (isObjectMissing(error)) {
      return { kind: "rejected", errorCode: "objectMissing" }
    }
    throw error
  }
  const size = head.ContentLength ?? Number.NaN
  if (!head.ETag) {
    return { kind: "rejected", errorCode: "objectMissing" }
  }
  if (size > destination.maxBytes) {
    return { kind: "rejected", errorCode: "fileTooLarge" }
  }
  if (size !== Number(row.sizeBytes)) {
    return { kind: "rejected", errorCode: "sizeMismatch" }
  }
  return { kind: "accepted", eTag: head.ETag }
}

const failAwaitingUpload = async (
  destination: TemporaryFileIntake,
  row: TemporaryFileModel,
  errorCode: TemporaryFileErrorCode,
): Promise<TemporaryFileModel> =>
  (await temporaryFileService.end(
    row,
    { status: "failed", errorCode },
    destination.policy,
  )) ?? (await rereadTemporaryFile(row))

/**
 * Hands a verified file to the queue. A failed enqueue leaves the row `queued`
 * for the recovery sweep, which checks the job by id before queueing again.
 */
const enqueueFile = async (
  row: TemporaryFileModel,
  enqueue: EnqueueTemporaryFile,
): Promise<void> => {
  try {
    await enqueue({
      jobId: temporaryFileJobId(row.id, row.enqueueGeneration),
      workspaceId: row.workspaceId,
      inboxId: row.inboxId,
      uploadId: row.id,
    })
  } catch (err) {
    logger.warn(
      { err, uploadId: row.id },
      "Could not queue a temporary file delivery; the recovery sweep retries",
    )
  }
}

/**
 * Idempotent: a row that is not `awaitingUpload` is returned as it is with
 * storage untouched. Otherwise the object is verified, the row moves to `queued`
 * by compare-and-set (a concurrent call that lost reads the winner), and the job
 * is queued once.
 */
export const completeTemporaryFile = async (
  destination: TemporaryFileIntake,
  scope: TemporaryFileScope,
  fileId: string,
  enqueue: EnqueueTemporaryFile,
): Promise<TemporaryFileModel> => {
  const row = await findOwnedTemporaryFile(destination, scope, fileId)
  if (row.status !== "awaitingUpload") {
    return row
  }
  const verdict = await verifyStoredObject(destination, row)
  if (verdict.kind === "rejected") {
    return await failAwaitingUpload(destination, row, verdict.errorCode)
  }
  const queued = await temporaryFileRepository.transition({
    from: versionOf(row),
    patch: queuedPatch(row, {
      eTag: verdict.eTag,
      policy: destination.policy,
    }),
  })
  if (!queued) {
    return await rereadTemporaryFile(row)
  }
  await enqueueFile(queued, enqueue)
  return queued
}

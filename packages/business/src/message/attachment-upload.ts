import { fileContextTypes } from "@chatbotx.io/database/partials"
import { fileRepository } from "@chatbotx.io/database/repositories"
import type { FileModel } from "@chatbotx.io/database/types"
import {
  getImageDimensions,
  guessFileTypeFromMimeType,
  isPreconditionFailed,
  isStorageObjectMissing,
  normalizeMimeType,
  PRESIGNED_UPLOAD_TTL_SECONDS,
  type UploadedFile,
  uploader,
} from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { MAX_UPLOAD_FILE_BYTES } from "@chatbotx.io/utils/file-upload-limit"
import {
  isSvgContentType,
  PLAIN_FILE_FIELDS,
} from "@chatbotx.io/utils/safe-content-type"
import { AttachmentUploadInvalidError, validationException } from "../errors"
import { fileService } from "../file/service"
import { logger } from "../logger"
import {
  contentMatchesDeclaredType,
  hasMediaSignature,
  MEDIA_SIGNATURE_HEAD_BYTES,
} from "../media/media-signature"

/** `File.subType` of a presigned upload made to be sent in a message. */
const MESSAGE_ATTACHMENT_SUBTYPE = "messageAttachment"

/** A person or token that did not send as a member: the owner segment of its temporary path. */
const API_OWNER_SEGMENT = "api"

const UNCLAIMED_COPY_DELETE_FAILED =
  "failed to delete an unclaimed attachment copy"

/** Enough of an image's start for its width and height. */
const IMAGE_HEAD_BYTES = 256 * 1024

export type UploadAttachmentRef = { uploadId: string }
type MediaFileAttachmentRef = { mediaFileId: string }
/** One entry of a send's `attachments`. */
export type MessageAttachmentRef = UploadAttachmentRef | MediaFileAttachmentRef

type UploadOwner = {
  workspaceId: string
  /** The member who sends; `null` for a workspace, account or MCP OAuth token (same rule as `resolveSenderForCaller`). */
  userId: string | null
}

/**
 * Where a presigned upload lands first. The prefix is `tmp/` so a storage
 * lifecycle rule on it (1 day) removes what was never sent; the owner segment
 * keeps members' uploads apart. Never taken from a client.
 */
export const attachmentTemporaryPath = (
  input: UploadOwner & { uploadId: string },
): string =>
  `tmp/message-attachments/${input.workspaceId}/${input.userId ?? API_OWNER_SEGMENT}/${input.uploadId}`

/**
 * Where a sent upload stays, under the File Manager's own prefix but not listed
 * in it. `attemptId` is new for each send attempt, so two sends of one upload
 * never write the same object: the claim's winner owns the bytes it copied, and
 * a losing or failed attempt can delete its own copy safely.
 */
export const attachmentFinalPath = (input: {
  workspaceId: string
  uploadId: string
  attemptId: string
}): string =>
  `public/space/${input.workspaceId}/media-library/messages/${input.uploadId}/${input.attemptId}`

export type CreatedAttachmentUpload = {
  uploadId: string
  uploadUrl: string
  /** The registered type to send as the PUT's `Content-Type` (`image/jpg` becomes `image/jpeg`). */
  contentType: string
  expiresAt: string
  maxBytes: number
}

/**
 * Signs a PUT to a temporary object and records who asked for it. An empty file
 * or one over the limit is refused before anything is signed.
 */
export async function createAttachmentUpload(
  input: UploadOwner & { fileName: string; mimeType: string; size: number },
): Promise<CreatedAttachmentUpload> {
  if (input.size <= 0) {
    throw validationException("size", "The file is empty")
  }
  if (input.size > MAX_UPLOAD_FILE_BYTES) {
    throw validationException("size", "The file is over the 50 MB limit", {
      maxBytes: MAX_UPLOAD_FILE_BYTES,
    })
  }
  const uploadId = createId()
  const path = attachmentTemporaryPath({ ...input, uploadId })
  const contentType = normalizeMimeType(input.mimeType)
  const uploadUrl = await uploader.getPresignedUpload(path)
  await fileService.createPending({
    id: uploadId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    contextType: fileContextTypes.enum.generic,
    subType: MESSAGE_ATTACHMENT_SUBTYPE,
    path,
    fileName: input.fileName,
    mimeType: contentType,
  })
  return {
    uploadId,
    uploadUrl,
    contentType,
    expiresAt: new Date(
      Date.now() + PRESIGNED_UPLOAD_TTL_SECONDS * 1000,
    ).toISOString(),
    maxBytes: MAX_UPLOAD_FILE_BYTES,
  }
}

/** An upload that exists, is the caller's, is unused and holds what it declared. */
export type ResolvedAttachmentUpload = UploadedFile & {
  uploadId: string
  temporaryPath: string
  finalPath: string
  /** The checked object's ETag: the copy requires it, so a replaced file is refused. */
  etag: string
}

const baseTypeOf = (mimeType: string): string =>
  normalizeMimeType(mimeType).split(";")[0]?.trim() ?? ""

/** The kind, type and size an image or other file is stored with. */
async function describeUpload(props: {
  row: FileModel
  head: Buffer | null
}): Promise<Pick<UploadedFile, "fileType" | "mimeType" | "width" | "height">> {
  const { row, head } = props
  if (isSvgContentType(row.mimeType)) {
    return PLAIN_FILE_FIELDS
  }
  const fileType = guessFileTypeFromMimeType(row.mimeType)
  if (fileType !== "image" || !head) {
    return { fileType, mimeType: row.mimeType }
  }
  const measured = await getImageDimensions(row.mimeType, head)
  // Only the first bytes were read, so a large image may not show its size:
  // keep it an image, without one, when its signature is valid (checked above).
  if (measured.fileType === "file" && !hasMediaSignature(row.mimeType)) {
    return { fileType: "file", mimeType: measured.mimeType }
  }
  return {
    fileType: "image",
    mimeType: row.mimeType,
    width: measured.width,
    height: measured.height,
  }
}

/**
 * The temporary object is gone. Another send of the same upload may have
 * claimed it and deleted the object, or the day's lifecycle rule ran: the row
 * tells them apart, and only a still unused upload is `notUploaded` (the
 * composer uploads it again, a claimed one may already have been sent).
 */
async function objectGoneError(props: {
  uploadId: string
  workspaceId: string
}): Promise<AttachmentUploadInvalidError> {
  const { uploadId, workspaceId } = props
  const row = await fileRepository.findByIdForWorkspace({
    id: uploadId,
    workspaceId,
  })
  return new AttachmentUploadInvalidError({
    uploadId,
    reason: row && row.status !== "pending" ? "alreadyUsed" : "notUploaded",
  })
}

/**
 * What a failed read or copy of an upload's temporary object means: a replaced
 * file (`PreconditionFailed`) is `notUploaded`, a vanished one is `objectGone`.
 * Any other error is returned unchanged, for the caller to throw.
 */
async function uploadStorageError(
  error: unknown,
  props: { uploadId: string; workspaceId: string },
): Promise<unknown> {
  if (isPreconditionFailed(error)) {
    return new AttachmentUploadInvalidError({
      uploadId: props.uploadId,
      reason: "notUploaded",
    })
  }
  if (isStorageObjectMissing(error)) {
    return await objectGoneError(props)
  }
  return error
}

async function resolveOne(
  owner: UploadOwner,
  row: FileModel,
): Promise<ResolvedAttachmentUpload> {
  const uploadId = row.id
  // The row is checked before the object: a second use still answers
  // `alreadyUsed` once the temporary object has been deleted.
  if (row.status !== "pending") {
    throw new AttachmentUploadInvalidError({ uploadId, reason: "alreadyUsed" })
  }
  const object = await uploader.headObject(row.path).catch((error: unknown) => {
    if (isStorageObjectMissing(error)) {
      return null
    }
    throw error
  })
  if (!object) {
    throw await objectGoneError({ uploadId, workspaceId: owner.workspaceId })
  }
  const size = object.ContentLength ?? 0
  if (size === 0) {
    throw new AttachmentUploadInvalidError({ uploadId, reason: "empty" })
  }
  if (size > MAX_UPLOAD_FILE_BYTES) {
    await uploader.deleteObject(row.path).catch((error: unknown) => {
      logger.warn(
        { err: error, uploadId },
        "failed to drop an oversized upload",
      )
    })
    throw new AttachmentUploadInvalidError({ uploadId, reason: "tooLarge" })
  }
  if (!object.ETag) {
    throw new AttachmentUploadInvalidError({ uploadId, reason: "notUploaded" })
  }
  if (baseTypeOf(object.ContentType ?? "") !== baseTypeOf(row.mimeType)) {
    throw new AttachmentUploadInvalidError({
      uploadId,
      reason: "contentTypeMismatch",
    })
  }
  const isImage = guessFileTypeFromMimeType(row.mimeType) === "image"
  const headBytes = isImage ? IMAGE_HEAD_BYTES : MEDIA_SIGNATURE_HEAD_BYTES
  // Read only while the object is still the one just measured: bytes swapped
  // between the HEAD and this read are never judged as the checked file.
  const head =
    isImage || hasMediaSignature(row.mimeType)
      ? await uploader
          .getObjectHead(row.path, headBytes, { ifMatch: object.ETag })
          .catch(async (error: unknown) => {
            throw await uploadStorageError(error, {
              uploadId,
              workspaceId: owner.workspaceId,
            })
          })
      : null
  if (head && !contentMatchesDeclaredType(row.mimeType, head)) {
    throw new AttachmentUploadInvalidError({
      uploadId,
      reason: "contentTypeMismatch",
    })
  }
  const finalPath = attachmentFinalPath({
    workspaceId: owner.workspaceId,
    uploadId,
    attemptId: createId(),
  })
  return {
    uploadId,
    name: row.fileName,
    originPath: finalPath,
    size,
    ...(await describeUpload({ row, head })),
    temporaryPath: row.path,
    finalPath,
    etag: object.ETag,
  }
}

/**
 * Resolves the uploads of one send, in the order given: each must be this
 * caller's (a caller with no user matches only token uploads), unused, present
 * in storage, not empty, not over the limit and what it declared. Nothing is
 * claimed or copied here.
 */
export async function resolveAttachmentUploads(
  input: UploadOwner & { uploadIds: string[] },
): Promise<ResolvedAttachmentUpload[]> {
  const rows = await fileRepository.listMessageAttachmentUploads({
    workspaceId: input.workspaceId,
    userId: input.userId,
    subType: MESSAGE_ATTACHMENT_SUBTYPE,
    ids: input.uploadIds,
  })
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  const ordered = input.uploadIds.map((uploadId) => {
    const row = rowsById.get(uploadId)
    if (!row) {
      throw new AttachmentUploadInvalidError({ uploadId, reason: "notFound" })
    }
    return row
  })
  return await Promise.all(ordered.map((row) => resolveOne(input, row)))
}

/**
 * Copies each upload to its final place, requiring the ETag that was checked.
 * A file replaced since is refused (S3 `PreconditionFailed`), and so is one
 * that vanished (`alreadyUsed` when a message used the upload meanwhile,
 * otherwise `notUploaded`); nothing is claimed. Each upload goes to its own
 * attempt's path, so when any copy fails every destination of the attempt is
 * deleted again rather than left in the permanent prefix: the failed copy too,
 * since its response may have been lost after the object was written.
 */
export async function copyAttachmentUploadsToFinalPlace(input: {
  workspaceId: string
  uploads: ResolvedAttachmentUpload[]
}): Promise<void> {
  const { workspaceId, uploads } = input
  await allOrCleanUp(
    uploads.map(async (upload) => {
      try {
        await uploader.copyObject(upload.temporaryPath, upload.finalPath, {
          ifMatch: upload.etag,
        })
      } catch (error) {
        throw await uploadStorageError(error, {
          uploadId: upload.uploadId,
          workspaceId,
        })
      }
    }),
    uploads.map((upload) => upload.finalPath),
    UNCLAIMED_COPY_DELETE_FAILED,
  )
}

/**
 * Marks the uploads used and points their rows at the final objects, all or
 * none. A claim is never released afterwards: `File` is in the main database
 * and messages are sharded, so an error after the claim does not prove the
 * message is missing, and a second copy sent to a customer is worse than an
 * upload the composer has to repeat.
 */
export async function claimAttachmentUploads(input: {
  workspaceId: string
  uploads: ResolvedAttachmentUpload[]
}): Promise<void> {
  let result: Awaited<
    ReturnType<typeof fileRepository.claimMessageAttachmentUploads>
  >
  try {
    result = await fileRepository.claimMessageAttachmentUploads({
      workspaceId: input.workspaceId,
      subType: MESSAGE_ATTACHMENT_SUBTYPE,
      claims: input.uploads.map((upload) => ({
        id: upload.uploadId,
        path: upload.finalPath,
        size: upload.size,
      })),
    })
  } catch (error) {
    // The transaction may have committed before the connection dropped, so the
    // copies are deleted only when the rows show it did not.
    if (await isClaimCommitted(input)) {
      return
    }
    throw error
  }
  if (!result.claimed) {
    // Nothing was claimed, so no message will point at these copies.
    await deleteStorageObjects(
      input.uploads.map((upload) => upload.finalPath),
      UNCLAIMED_COPY_DELETE_FAILED,
    )
    throw new AttachmentUploadInvalidError({
      uploadId: result.uploadId,
      reason: "alreadyUsed",
    })
  }
}

/**
 * After a claim that threw: whether it committed, read from the rows (the claim
 * is all or none, so one row pointing at this attempt's copy means all do).
 * When it did not, this attempt's copies are deleted. When the rows cannot be
 * read the outcome is unknown, so the copies stay: an orphan object is cheaper
 * than a message whose files are gone.
 */
async function isClaimCommitted(input: {
  workspaceId: string
  uploads: ResolvedAttachmentUpload[]
}): Promise<boolean> {
  try {
    const rows = await Promise.all(
      input.uploads.map((upload) =>
        fileRepository.findByIdForWorkspace({
          id: upload.uploadId,
          workspaceId: input.workspaceId,
        }),
      ),
    )
    const committed = rows.some(
      (row, index) =>
        row?.status === "uploaded" &&
        row.path === input.uploads[index]?.finalPath,
    )
    if (!committed) {
      await deleteStorageObjects(
        input.uploads.map((upload) => upload.finalPath),
        UNCLAIMED_COPY_DELETE_FAILED,
      )
    }
    return committed
  } catch (error) {
    logger.warn(
      { err: error },
      "could not tell whether an attachment claim committed; keeping its copies",
    )
    return false
  }
}

/**
 * Deletes objects no message will reference (their paths are new for each
 * attempt; a missing key is harmless to delete). Best effort: a failure is
 * logged with `logMessage` and never replaces the error that ended the send.
 */
export async function deleteStorageObjects(
  paths: string[],
  logMessage: string,
): Promise<void> {
  await Promise.all(
    paths.map((path) =>
      uploader.deleteObject(path).catch((error: unknown) => {
        logger.warn({ err: error, path }, logMessage)
      }),
    ),
  )
}

/**
 * Waits for every started operation. When any rejected, deletes every
 * destination (a rejected copy may still have written its object, the response
 * can be lost) and throws the first reason; otherwise returns the results in order.
 */
export async function allOrCleanUp<T>(
  operations: Promise<T>[],
  destinationPaths: string[],
  logMessage: string,
): Promise<T[]> {
  const results = await Promise.allSettled(operations)
  const failed = results.find((result) => result.status === "rejected")
  if (failed) {
    await deleteStorageObjects(destinationPaths, logMessage)
    throw failed.reason
  }
  return results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  )
}

/** A failure only leaves an object for the storage lifecycle rule on `tmp/`. */
export async function deleteTemporaryAttachmentObjects(
  uploads: ResolvedAttachmentUpload[],
): Promise<void> {
  await deleteStorageObjects(
    uploads.map((upload) => upload.temporaryPath),
    "failed to delete a temporary attachment object",
  )
}

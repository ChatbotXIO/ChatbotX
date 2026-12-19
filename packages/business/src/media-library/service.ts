import { db } from "@chatbotx.io/database/client"
import { fileContextTypes } from "@chatbotx.io/database/partials"
import {
  mediaLibraryFileRepository,
  mediaLibraryFolderRepository,
} from "@chatbotx.io/database/repositories"
import type {
  MediaLibraryFileModel,
  MediaLibraryFolderModel,
} from "@chatbotx.io/database/types"
import { isStorageObjectMissing, uploader } from "@chatbotx.io/filesystem"
import { isSafeStoragePath } from "@chatbotx.io/filesystem/storage-key"
import { createId } from "@chatbotx.io/utils"
import { MAX_UPLOAD_FILE_BYTES } from "@chatbotx.io/utils/file-upload-limit"
import { enqueueMediaNormalize } from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import {
  ChatbotXException,
  conflictException,
  MediaLibraryFileInvalidError,
  notFoundException,
  validationException,
} from "../errors"
import { fileService } from "../file/service"
import { logger } from "../logger"
import {
  contentMatchesDeclaredType,
  hasMediaSignature,
  MEDIA_SIGNATURE_HEAD_BYTES,
} from "../media/media-signature"
import { resolveTenantSettings } from "../platform/settings"
import { getPublicFileUrl } from "../utils"
import { emitMediaLibraryFileChanged } from "./notify"

type CreateFileInput = {
  workspaceId: string
  folderId?: string | null
  name: string
  path: string
  mimeType: string
  size: number
  /** Made by an AI model; the label travels with the file (see `AiMediaJob`). */
  aiGenerated?: boolean
}

type FolderWithFileCount = MediaLibraryFolderModel & { fileCount: number }

export type MediaLibraryFileWithUrl = MediaLibraryFileModel & { url: string }

const READABLE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
])

/** Refusal code of a retry of a file that is not `failed`. */
export const MEDIA_NOT_RETRYABLE_CODE = "mediaNotRetryable"

/** Failure reasons that are the file's own fault: another try ends the same way. */
const PERMANENT_NORMALIZE_REASONS: ReadonlySet<string> = new Set([
  "hdrUnsupported",
  "noVideoStream",
  "tooLarge",
  "tooLong",
  "unreadable",
])

/** The files normalization looks at: images and videos. Anything else (a PDF, audio) is `ready` at once. */
const normalizeKindOf = (mimeType: string): "image" | "video" | null => {
  if (mimeType.startsWith("video/")) {
    return "video"
  }
  return mimeType.startsWith("image/") ? "image" : null
}

/** What a seller sees when a retry could help: not the file's own fault. */
export const isRetryableNormalizeFailure = (reason: string | null): boolean =>
  !(reason && PERMANENT_NORMALIZE_REASONS.has(reason))

const STUCK_AFTER_MS = 60 * 60_000
const STUCK_SWEEP_LIMIT = 100

class MediaLibraryService extends BaseService {
  /**
   * Folders for the sidebar, each carrying how many files it holds. The count
   * comes from a grouped aggregate rather than a per-folder query so the list
   * stays one round trip regardless of folder count.
   */
  async listFolders(input: {
    workspaceId: string
  }): Promise<FolderWithFileCount[]> {
    const { workspaceId } = input
    const [folders, fileCounts] = await Promise.all([
      mediaLibraryFolderRepository.listByWorkspace({ workspaceId }),
      mediaLibraryFileRepository.countByFolder({ workspaceId }),
    ])

    const fileCountByFolderId = new Map(
      fileCounts.map((row) => [row.folderId, row.count]),
    )

    return folders.map((folder) => ({
      ...folder,
      fileCount: fileCountByFolderId.get(folder.id) ?? 0,
    }))
  }

  async createFolder(input: {
    workspaceId: string
    name: string
  }): Promise<MediaLibraryFolderModel> {
    return await mediaLibraryFolderRepository.create({
      id: createId(),
      name: input.name,
      workspaceId: input.workspaceId,
    })
  }

  async renameFolder(input: {
    workspaceId: string
    folderId: string
    name: string
  }): Promise<void> {
    await mediaLibraryFolderRepository.rename({
      folderId: input.folderId,
      workspaceId: input.workspaceId,
      name: input.name,
    })
  }

  async moveFiles(input: {
    workspaceId: string
    fileIds: string[]
    folderId?: string | null
  }): Promise<void> {
    await mediaLibraryFileRepository.moveToFolder({
      workspaceId: input.workspaceId,
      fileIds: input.fileIds,
      folderId: input.folderId ?? null,
    })
  }

  /**
   * Stamps `lastAccessedAt` so the "Recent" filter reflects real usage. Scoped
   * by workspace, so a file id from another workspace touches nothing.
   */
  async recordFileAccess(input: {
    workspaceId: string
    fileId: string
  }): Promise<void> {
    await mediaLibraryFileRepository.touchLastAccessedAt({
      workspaceId: input.workspaceId,
      fileId: input.fileId,
    })
  }

  async deleteFolder(input: {
    workspaceId: string
    folderId: string
  }): Promise<void> {
    const { workspaceId, folderId } = input
    // The delete returns the paths it removed, so a normalization settling
    // meanwhile cannot leave a replacement object behind. Objects go after commit.
    const files = await db.transaction(async (tx) => {
      const deleted = await mediaLibraryFileRepository.deleteByFolder(
        { workspaceId, folderId },
        tx,
      )
      await mediaLibraryFolderRepository.deleteById(
        { folderId, workspaceId },
        tx,
      )
      return deleted
    })
    for (const file of files) {
      await this.deleteObjects(file, "deleteMediaLibraryFolder")
    }
  }

  /**
   * `verifyContent` is for a file the caller uploaded to a presigned URL: the
   * object's first bytes must be the image or video type it was declared as
   * (the `Content-Type` and the extension are the uploader's word), else 422
   * and the object is removed. A declared type with no known signature (a PDF)
   * is not judged.
   */
  async createFile(
    input: CreateFileInput,
    options: { verifyContent?: boolean } = {},
  ): Promise<MediaLibraryFileWithUrl> {
    // `path` is client-supplied and must be confirmed to live under this
    // workspace's own storage prefix before we persist it — otherwise a
    // workspace member could register another workspace's real S3 object as
    // their own Media Library file, then delete it via
    // deleteMediaLibraryFileAction (see genericHandler's identical check in
    // apps/builder/src/lib/upload/handlers.ts).
    const isWorkspaceScopedPath =
      isSafeStoragePath(input.path) &&
      (input.path.startsWith(`workspaces/${input.workspaceId}/`) ||
        input.path.startsWith(`public/space/${input.workspaceId}/`))
    if (!isWorkspaceScopedPath) {
      throw new ChatbotXException("Invalid file path", "invalidPath", 400)
    }
    // For an upload the caller made, the stored object is the truth: its size
    // replaces the declared one, and a missing, empty or oversized object is refused.
    const size = options.verifyContent
      ? await this.verifyUploadedObject(input)
      : input.size

    // Only here does a file start `processing`: the worker checks it against
    // the networks' limits and may replace the object.
    const normalizeKind = normalizeKindOf(input.mimeType)
    const file = await mediaLibraryFileRepository.create({
      status: normalizeKind ? "processing" : "ready",
      id: createId(),
      workspaceId: input.workspaceId,
      folderId: input.folderId ?? null,
      name: input.name,
      path: input.path,
      mimeType: input.mimeType,
      size,
      aiGenerated: input.aiGenerated ?? false,
    })

    if (normalizeKind) {
      await this.enqueueNormalize({
        fileId: file.id,
        kind: normalizeKind,
        workspaceId: input.workspaceId,
      })
    }

    const { storageUrl } = await resolveTenantSettings({
      workspaceId: input.workspaceId,
    })

    return { ...file, url: getPublicFileUrl(file.path, storageUrl) }
  }

  /**
   * Never throws: the row is already `processing`, and the hourly sweep
   * enqueues it again when this add is lost (Redis down).
   */
  private async enqueueNormalize(props: {
    fileId: string
    kind: "image" | "video"
    workspaceId: string
  }): Promise<void> {
    try {
      await enqueueMediaNormalize(props)
    } catch (error) {
      logger.warn(
        { err: error, fileId: props.fileId },
        "media-library: could not enqueue the normalization; the hourly sweep will",
      )
    }
  }

  /**
   * The worker's result for a file still `processing`: `ready` (with the new
   * object when it re-encoded) or `failed`. One conditional update decides, so
   * a delete, a retry or a second worker that got there first wins and this
   * returns `false`: the caller then removes the object it just uploaded.
   */
  async settleNormalization(input: {
    fileId: string
    result: Parameters<
      typeof mediaLibraryFileRepository.settleProcessing
    >[0]["result"]
    workspaceId: string
  }): Promise<boolean> {
    const settled = await db.transaction((tx) =>
      mediaLibraryFileRepository.settleProcessing(
        {
          id: input.fileId,
          result: input.result,
          workspaceId: input.workspaceId,
        },
        tx,
      ),
    )
    if (!settled) {
      return false
    }
    await emitMediaLibraryFileChanged({
      fileId: input.fileId,
      status: settled.status,
      workspaceId: input.workspaceId,
    })
    return true
  }

  /**
   * A seller (or an agent) asks to try a failed file again. Only a `failed`
   * file goes back to `processing`; a file already `processing` or `ready` is
   * returned as it is, so a repeated call is harmless.
   */
  async retryProcessing(input: {
    fileId: string
    workspaceId: string
  }): Promise<MediaLibraryFileWithUrl> {
    const file = await this.findFile(input)
    if (file.status === "failed") {
      const kind = normalizeKindOf(file.mimeType)
      if (!(kind && isRetryableNormalizeFailure(file.statusReason))) {
        throw conflictException(
          "This file cannot be made usable; upload another one",
          MEDIA_NOT_RETRYABLE_CODE,
        )
      }
      const reset = await mediaLibraryFileRepository.resetFailedToProcessing({
        id: input.fileId,
        workspaceId: input.workspaceId,
      })
      if (reset) {
        await this.enqueueNormalize({ ...input, kind })
        return await this.findFile(input)
      }
    }
    return file
  }

  /**
   * The hourly sweep: files `processing` for over an hour (a lost job, a worker
   * that died) are enqueued again. Picking a file stamps it, so a file the
   * worker skips (a blocked owner) goes to the back instead of filling every sweep.
   */
  async requeueStuckProcessing(now: Date = new Date()): Promise<number> {
    const stuck = await mediaLibraryFileRepository.claimStuckProcessing({
      limit: STUCK_SWEEP_LIMIT,
      olderThan: new Date(now.getTime() - STUCK_AFTER_MS),
    })
    for (const file of stuck) {
      const kind = normalizeKindOf(file.mimeType)
      if (kind) {
        await this.enqueueNormalize({
          fileId: file.id,
          kind,
          workspaceId: file.workspaceId,
        })
      }
    }
    return stuck.length
  }

  /**
   * A file the caller uploaded to a presigned URL must exist, hold bytes and be
   * at most the upload limit, whatever its type; returns its measured size. An
   * oversized object is removed only when it is a Media Library upload of this
   * workspace that no File Manager row uses: the path comes from the client.
   */
  private async verifyUploadedObject(input: CreateFileInput): Promise<number> {
    const object = await uploader
      .headObject(input.path)
      .catch((error: unknown) => {
        if (isStorageObjectMissing(error)) {
          return null
        }
        throw error
      })
    if (!object) {
      throw new MediaLibraryFileInvalidError({ reason: "notUploaded" })
    }
    const size = object.ContentLength ?? 0
    if (size === 0) {
      throw new MediaLibraryFileInvalidError({ reason: "empty" })
    }
    if (size > MAX_UPLOAD_FILE_BYTES) {
      await this.dropOversizedUpload(input)
      throw new MediaLibraryFileInvalidError({ reason: "tooLarge" })
    }
    await this.assertContentMatchesType(input.path, input.mimeType)
    return size
  }

  private async dropOversizedUpload(input: CreateFileInput): Promise<void> {
    const libraryPrefix = `public/space/${input.workspaceId}/media-library/`
    const isLibraryUpload =
      input.path.startsWith(libraryPrefix) &&
      !input.path.startsWith(`${libraryPrefix}messages/`)
    if (
      !isLibraryUpload ||
      (await mediaLibraryFileRepository.findByPath({
        workspaceId: input.workspaceId,
        path: input.path,
      }))
    ) {
      return
    }
    await uploader.deleteObject(input.path).catch((error: unknown) => {
      logger.warn({ err: error, path: input.path }, "failed to drop an upload")
    })
  }

  private async assertContentMatchesType(
    path: string,
    mimeType: string,
  ): Promise<void> {
    if (!hasMediaSignature(mimeType)) {
      return
    }
    const head = await uploader
      .getObjectHead(path, MEDIA_SIGNATURE_HEAD_BYTES)
      .catch((error: unknown) => {
        // Nothing was uploaded to the path, or the object is empty.
        if (
          error instanceof Error &&
          (error.name === "NoSuchKey" || error.name === "InvalidRange")
        ) {
          return null
        }
        throw error
      })
    if (head && contentMatchesDeclaredType(mimeType, head)) {
      return
    }
    if (head) {
      await uploader.deleteObject(path).catch((error: unknown) => {
        logger.warn({ err: error, path }, "failed to drop a mismatched upload")
      })
    }
    throw validationException(
      "mimeType",
      head
        ? `The file's content is not ${mimeType}`
        : "The file was not uploaded to this path, or it is empty",
    )
  }

  /**
   * Mints a workspace-scoped storage key plus a presigned PUT URL (5 minutes)
   * for a Media Library upload. The key is derived here, never accepted from
   * the caller — `createFile` only validates the workspace prefix, so a
   * client-chosen key would be the cross-workspace vector that check exists
   * to close. Mirrors the prefix the builder's DirectUploadButton uses
   * (`public/space/<workspaceId>/media-library/...`) so token-uploaded and
   * UI-uploaded objects share one namespace.
   */
  async presignUpload(input: {
    workspaceId: string
    fileName: string
    mimeType: string
    /** Declared size; refused before anything is signed when empty or over the limit. */
    size?: number
  }): Promise<{
    path: string
    uploadUrl: string
    publicUrl: string
    maxBytes: number
  }> {
    if (input.size !== undefined && input.size <= 0) {
      throw new MediaLibraryFileInvalidError({ reason: "empty" })
    }
    if (input.size !== undefined && input.size > MAX_UPLOAD_FILE_BYTES) {
      throw new MediaLibraryFileInvalidError({ reason: "tooLarge" })
    }
    const path = `public/space/${input.workspaceId}/media-library/${createId()}`
    const uploadUrl = await uploader.getPresignedUpload(path)
    const { storageUrl } = await resolveTenantSettings({
      workspaceId: input.workspaceId,
    })
    const publicUrl = getPublicFileUrl(path, storageUrl)

    await fileService.createPending({
      workspaceId: input.workspaceId,
      userId: null,
      contextType: fileContextTypes.enum.generic,
      subType: "generic",
      path,
      fileName: input.fileName,
      mimeType: input.mimeType,
    })

    return { path, uploadUrl, publicUrl, maxBytes: MAX_UPLOAD_FILE_BYTES }
  }

  /**
   * The workspace's files among `ids`, each with its fetchable `url`, in ONE
   * query. An id that is not this workspace's, or no longer exists, is left out.
   */
  async findFiles(input: {
    workspaceId: string
    ids: string[]
  }): Promise<MediaLibraryFileWithUrl[]> {
    if (input.ids.length === 0) {
      return []
    }
    const [files, { storageUrl }] = await Promise.all([
      mediaLibraryFileRepository.findByIds({
        ids: input.ids,
        workspaceId: input.workspaceId,
      }),
      resolveTenantSettings({ workspaceId: input.workspaceId }),
    ])
    return files.map((file) => ({
      ...file,
      url: getPublicFileUrl(file.path, storageUrl),
    }))
  }

  /**
   * Confirms a file exists in this workspace and returns it with a fetchable
   * `url` — backs the public API's get-one endpoint.
   */
  async findFile(input: {
    workspaceId: string
    fileId: string
  }): Promise<MediaLibraryFileWithUrl> {
    const file = await mediaLibraryFileRepository.findById({
      id: input.fileId,
      workspaceId: input.workspaceId,
    })
    if (!file) {
      throw notFoundException(`MediaLibraryFile ${input.fileId} not found`)
    }

    const { storageUrl } = await resolveTenantSettings({
      workspaceId: input.workspaceId,
    })

    return { ...file, url: getPublicFileUrl(file.path, storageUrl) }
  }

  /**
   * Reads a raster image from the workspace's library as base64, for callers
   * that must inline it (Mini App / WhatsApp Flow images). Only JPEG, PNG,
   * WebP and GIF files up to `maxBytes` are read.
   */
  async readImage(input: {
    workspaceId: string
    fileId: string
    maxBytes: number
  }): Promise<{ mimeType: string; base64: string }> {
    const file = await mediaLibraryFileRepository.findById({
      id: input.fileId,
      workspaceId: input.workspaceId,
    })
    if (!file) {
      throw notFoundException(`MediaLibraryFile ${input.fileId} not found`)
    }
    if (!READABLE_IMAGE_TYPES.has(file.mimeType)) {
      throw validationException(
        "fileId",
        "Only JPEG, PNG, WebP or GIF images can be used",
      )
    }
    if (file.size > input.maxBytes) {
      throw validationException("fileId", "The image is too large")
    }
    const bytes = await uploader.getObject(file.path)
    return { mimeType: file.mimeType, base64: bytes.toString("base64") }
  }

  /**
   * Removes a stored object nothing in the workspace refers to (a raw upload
   * whose Media Library row could not be written). Never throws.
   */
  async deleteObjectIfUnreferenced(input: {
    path: string
    workspaceId: string
  }): Promise<void> {
    try {
      const referenced = await mediaLibraryFileRepository.findByPath(input)
      if (!referenced) {
        await uploader.deleteObject(input.path)
      }
    } catch (error) {
      logger.warn(
        { err: error },
        `deleteObjectIfUnreferenced: failed for ${input.path}`,
      )
    }
  }

  /** Removes a file's object and, after a re-encode, the original it replaced. Never throws. */
  private async deleteObjects(
    file: { originalPath: string | null; path: string },
    context: string,
  ): Promise<void> {
    for (const path of [file.path, file.originalPath]) {
      if (!path) {
        continue
      }
      try {
        await uploader.deleteObject(path)
      } catch (error) {
        logger.warn({ err: error }, `${context}: S3 delete failed for ${path}`)
      }
    }
  }

  async deleteFile(input: {
    workspaceId: string
    fileId: string
  }): Promise<void> {
    // The delete itself returns the paths it removed: a normalization that
    // settles in between cannot leave its replacement object behind.
    const file = await mediaLibraryFileRepository.deleteById({
      id: input.fileId,
      workspaceId: input.workspaceId,
    })
    if (!file) {
      throw notFoundException(`MediaLibraryFile ${input.fileId} not found`)
    }
    await this.deleteObjects(file, "deleteMediaLibraryFile")
  }

  /**
   * Removes the ROW of a file no social post uses; the row lock and the
   * reference check run in one transaction (see the repository method). The
   * storage object is NOT touched unless `shouldDeleteObject(path)` says so
   * (only for a path that is never shared); it is then deleted after the
   * commit. Returns whether the row was deleted.
   */
  async deleteFileUnlessUsedByPosts(input: {
    fileId: string
    shouldDeleteObject?: (path: string) => boolean
    workspaceId: string
  }): Promise<boolean> {
    const result = await mediaLibraryFileRepository.deleteIfUnusedByPosts({
      id: input.fileId,
      workspaceId: input.workspaceId,
    })
    if (!result.deleted) {
      return false
    }
    if (input.shouldDeleteObject?.(result.path)) {
      await this.deleteObjects(result, "deleteFileUnlessUsedByPosts")
    }
    return true
  }

  /**
   * Sets the explicit favourite state and returns the updated file with its
   * fetchable `url` — addressable by an API client, unlike a bare toggle.
   *
   * `preloadedFile` lets a caller that already fetched the row (e.g.
   * `toggleFavourite`, which needs the current state to flip it) skip the
   * redundant `findById` + `resolveTenantSettings` this method would
   * otherwise repeat.
   */
  async setFavourite(input: {
    workspaceId: string
    fileId: string
    isFavourite: boolean
    preloadedFile?: MediaLibraryFileWithUrl
  }): Promise<MediaLibraryFileWithUrl> {
    const file = input.preloadedFile ?? (await this.findFile(input))

    await mediaLibraryFileRepository.setFavourite({
      id: input.fileId,
      workspaceId: input.workspaceId,
      isFavourite: input.isFavourite,
    })

    return {
      ...file,
      isFavourite: input.isFavourite,
    }
  }

  async toggleFavourite(input: {
    workspaceId: string
    fileId: string
  }): Promise<MediaLibraryFileWithUrl> {
    const file = await this.findFile(input)
    return await this.setFavourite({
      ...input,
      isFavourite: !file.isFavourite,
      preloadedFile: file,
    })
  }
}

export const mediaLibraryService = new MediaLibraryService()

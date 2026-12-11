import type { MediaLibraryFileStatus } from "@chatbotx.io/database/partials"
import { conflictException } from "../errors"

/** Refusal code of "publish now" while a file is still being optimized (409, `data.fileIds` lists their ids, comma separated). */
export const SOCIAL_POST_MEDIA_PROCESSING_CODE = "mediaProcessing"
/** A scheduled target that waited 2 h for its file ends `failed` with this error code. */
export const SOCIAL_POST_MEDIA_NOT_READY_CODE = "mediaNotReady"
/** How long a due target waits for a file still being optimized, counted from its time. */
export const MEDIA_WAIT_LIMIT_MS = 2 * 60 * 60 * 1000
/** Between two looks at the file while a due target waits. */
export const MEDIA_WAIT_RETRY_MS = 60 * 1000

export type UnreadyMedia = { failed: string[]; processing: string[] }

/**
 * The library files of a media list that are not usable yet. The rows come
 * from the repository's read, which joins `MediaLibraryFile`: the status is the
 * file's own now, not a copy taken when the post was saved.
 */
export function unreadyMedia(
  media: readonly {
    fileStatus: MediaLibraryFileStatus
    mediaLibraryFileId: string | null
  }[],
): UnreadyMedia {
  const unready: UnreadyMedia = { failed: [], processing: [] }
  for (const row of media) {
    if (
      row.mediaLibraryFileId &&
      (row.fileStatus === "processing" || row.fileStatus === "failed")
    ) {
      unready[row.fileStatus].push(row.mediaLibraryFileId)
    }
  }
  return unready
}

/** 409 for "publish now" while files are being optimized: wait for them, or schedule. */
export const mediaProcessingException = (fileIds: string[]) => {
  const error = conflictException(
    "A file of this post is still being optimized; publish when it is ready, or schedule the post",
    SOCIAL_POST_MEDIA_PROCESSING_CODE,
  )
  // `data` holds plain values (it also feeds message params): ids joined, like other structured codes.
  error.data = { fileIds: fileIds.join(",") }
  return error
}

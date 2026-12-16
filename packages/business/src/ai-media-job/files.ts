import type { AiMediaJobModel } from "@chatbotx.io/database/types"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import { logger } from "../logger"
import { mediaLibraryService } from "../media-library/service"

const importedFiles = z.object({ importedFileIds: z.array(z.string()) })

/**
 * Every library file a job made and that is garbage once the job is canceled
 * or failed: its `resultFileIds`, the scene pictures its progress recorded,
 * and the pictures `createMedia` imported from scene urls (copies made for this
 * job only, so nothing else uses them).
 */
export const filesMadeByAiMediaJob = (
  job: Pick<AiMediaJobModel, "input" | "progress" | "resultFileIds">,
): string[] => [
  ...job.resultFileIds,
  ...(importedFiles.safeParse(job.input).data?.importedFileIds ?? []),
  ...(job.progress.sceneImageFileIds ?? []).filter(
    (id): id is string => id !== null,
  ),
]

/**
 * Deletes the library files a media job made (its `resultFileIds`) once the
 * row no longer uses them: it was canceled, or ended `failed` without a worker
 * to clean up. A file a post already picked is kept, and one that cannot be
 * deleted is logged, never thrown, so the others still go.
 */
export async function deleteAiMediaJobFiles(props: {
  fileIds: readonly string[]
  workspaceId: string
}): Promise<void> {
  for (const fileId of props.fileIds) {
    try {
      await mediaLibraryService.deleteFileUnlessUsedByPosts({
        fileId,
        shouldDeleteObject: () => true,
        workspaceId: props.workspaceId,
      })
    } catch (err) {
      logger.warn(
        { err: normalizeError(err), fileId, workspaceId: props.workspaceId },
        "Could not delete a file of an AI media job that did not use it",
      )
    }
  }
}

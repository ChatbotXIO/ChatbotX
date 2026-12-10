import { mediaLibraryFileService } from "@chatbotx.io/business"
import { ObjectTooLargeError, readCappedObject } from "../shared/capped-object"

/** `errorCode`s a library picture can end a job with (the UI translates them). */
export const SCENE_IMAGE_MISSING = "sceneImageMissing"
export const SCENE_IMAGE_INVALID = "sceneImageInvalid"

/** A picture larger than this is refused before it is decoded. */
const IMAGE_MAX_BYTES = 25 * 1024 * 1024

export type LoadedImage = { aiGenerated: boolean; bytes: Buffer }

/** The row stopped being this run's (canceled, or taken over): nothing more to write. */
export class ClaimLostError extends Error {}

/**
 * A library image of the workspace, or the `errorCode` that says why it cannot
 * be used: a file whose conversion failed is not used, one still being
 * converted is (a URL imported for this job is `processing` when the job
 * starts; its stored object is already there), and the size that counts is the
 * stored object's (the row's `size` is what the client declared), read with a
 * byte cap.
 */
export async function loadLibraryImage(
  workspaceId: string,
  fileId: string,
): Promise<LoadedImage | string> {
  const file = await mediaLibraryFileService.findById({
    id: fileId,
    workspaceId,
  })
  if (!file) {
    return SCENE_IMAGE_MISSING
  }
  if (file.status === "failed" || !file.mimeType.startsWith("image/")) {
    return SCENE_IMAGE_INVALID
  }
  try {
    return {
      aiGenerated: file.aiGenerated,
      bytes: await readCappedObject(file.path, IMAGE_MAX_BYTES),
    }
  } catch (err) {
    if (err instanceof ObjectTooLargeError) {
      return SCENE_IMAGE_INVALID
    }
    throw err
  }
}

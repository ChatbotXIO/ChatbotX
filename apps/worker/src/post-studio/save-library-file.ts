import { mediaLibraryService } from "@chatbotx.io/business"
import { uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../lib/logger"

/**
 * Stores bytes the worker made as a library file and returns its id. The
 * storage key is made here under the workspace's own prefix; when the library
 * row cannot be written the object is removed again.
 */
export async function saveGeneratedLibraryFile(props: {
  aiGenerated: boolean
  bytes: Buffer
  mimeType: string
  name: string
  signal: AbortSignal
  workspaceId: string
}): Promise<string> {
  const path = `public/space/${props.workspaceId}/media-library/${createId()}`
  await uploader.putObject(
    path,
    props.bytes,
    { ContentType: props.mimeType },
    props.signal,
  )
  try {
    const file = await mediaLibraryService.createFile({
      aiGenerated: props.aiGenerated,
      mimeType: props.mimeType,
      name: props.name,
      path,
      size: props.bytes.byteLength,
      workspaceId: props.workspaceId,
    })
    return file.id
  } catch (err) {
    await uploader.deleteObject(path).catch((deleteErr: unknown) => {
      logger.warn(
        { err: normalizeError(deleteErr), path },
        "Could not remove the object of a library file that failed to save",
      )
    })
    throw err
  }
}

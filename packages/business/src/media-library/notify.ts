import type { MediaLibraryFileStatus } from "@chatbotx.io/database/partials"
import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import { logger } from "../logger"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/**
 * Tells every open page that a library file finished normalization. Call after
 * the write has committed. Best effort: a Redis failure is logged and never
 * reaches the write.
 */
export const emitMediaLibraryFileChanged = async (change: {
  fileId: string
  status: MediaLibraryFileStatus
  workspaceId: string
}): Promise<void> => {
  try {
    await queueWorkspaceRealtimeEvent(change.workspaceId, {
      data: { fileId: change.fileId, status: change.status },
      eventType: RealtimeEventType.mediaLibraryFileChanged,
    })
  } catch (err) {
    logger.warn(
      { err, fileId: change.fileId },
      "media-library: realtime event failed",
    )
  }
}

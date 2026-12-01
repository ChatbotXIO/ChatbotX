import {
  channelPostAuthorAvatarService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import { createPostAuthorAvatarOps } from "@chatbotx.io/channel-registry/post-author-avatar-ops"
import type { LowJobRefreshPostAuthorAvatar } from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"

/**
 * Fetches and re-hosts one post creator's picture. The service never throws
 * for a network, storage or credential problem (it records the attempt), so
 * BullMQ never retries this job; the next list view retries a day later.
 */
export async function refreshPostAuthorAvatar(
  data: LowJobRefreshPostAuthorAvatar["data"],
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const outcome = await channelPostAuthorAvatarService.refresh(
      data,
      createPostAuthorAvatarOps(),
    )
    logger.info(
      {
        channelPostAuthorId: data.channelPostAuthorId,
        outcome,
        workspaceId: data.workspaceId,
      },
      "post author avatar refreshed",
    )
  })
}

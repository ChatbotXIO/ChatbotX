"use server"

import { messagingAdsConnectionService } from "@chatbotx.io/business"
import { workspaceIdAndIdRequestParams } from "@/features/common/schema"
import { adsActionClientAllowExpired } from "@/lib/safe-action"
import { connectMessagingAdsRequest } from "./schema"

/** `bindArgsParsedInputs`: `[workspaceId, integrationId]`. Deletes the `MessagingAdsConnection` row (and invalidates its cache), then best-effort revokes `ads_management`/`ads_read` only when no other connection of the same Facebook user needs them — see `messagingAdsConnectionService.revokeAndDisconnect`. */
export const disconnectMessagingAdsAction = adsActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .inputSchema(connectMessagingAdsRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
      parsedInput,
    }) => {
      await messagingAdsConnectionService.revokeAndDisconnect({
        workspaceId,
        channel: parsedInput.channel,
        integrationId,
      })
    },
  )

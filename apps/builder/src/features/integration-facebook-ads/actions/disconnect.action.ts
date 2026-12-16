"use server"

import { integrationFacebookAdsService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { adsActionClientAllowExpired } from "@/lib/safe-action"

export const disconnectFacebookAdsAction = adsActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
    }: {
      bindArgsParsedInputs: [string]
    }) => {
      await integrationFacebookAdsService.revokeAndDisconnect(workspaceId)
    },
  )

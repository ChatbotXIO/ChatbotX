"use server"

import { integrationTiktokAdsService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { adsActionClientAllowExpired } from "@/lib/safe-action"

export const disconnectTiktokAdsAction = adsActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
    }: {
      bindArgsParsedInputs: [string]
    }) => {
      await integrationTiktokAdsService.disconnect(workspaceId)
    },
  )

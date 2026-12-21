"use server"

import { tiktokIntegrationService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"

/**
 * Sets or clears the TikTok welcome flow. Validation, template lock and audit
 * live in `tiktokIntegrationService.updateWelcomeFlow`, shared with the public
 * API `tiktokChannels.updateWelcomeFlow`.
 */
export const updateTiktokWelcomeFlowAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .inputSchema(z.object({ welcomeFlowId: zodBigintAsString().nullable() }))
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
      parsedInput: { welcomeFlowId },
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
      parsedInput: { welcomeFlowId: string | null }
    }) =>
      await tiktokIntegrationService.updateWelcomeFlow({
        workspaceId,
        id,
        welcomeFlowId,
      }),
  )

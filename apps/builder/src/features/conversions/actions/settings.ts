"use server"

import { conversionsService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { conversionsActionClient } from "@/lib/safe-action"
import { updateConversionSettingsRequest } from "../schema/settings"

/** The browser twin of `conversionSettings.update`. */
export const updateConversionSettingsAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(updateConversionSettingsRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
      await conversionsService.updateSettings(workspaceId, parsedInput),
  )

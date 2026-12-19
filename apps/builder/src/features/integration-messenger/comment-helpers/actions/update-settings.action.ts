"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import { commentHelperOperations } from "../lib/operations"
import { commentHelperSettingsSchema } from "../schema"

export const updateCommentHelperSettingsAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(commentHelperSettingsSchema.partial())
  .action(
    async ({ bindArgsParsedInputs: [workspaceId, channelId], parsedInput }) => {
      await assertWorkspaceSuperAdmin(workspaceId)
      return await commentHelperOperations.updateSettings({
        workspaceId,
        channelId,
        patch: parsedInput,
      })
    },
  )

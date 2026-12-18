"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import { commentHelperOperations } from "../lib/operations"

export const removeCommentHelperAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(z.object({ helperId: zodBigintAsString() }))
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, channelId],
      parsedInput: { helperId },
    }) => {
      await assertWorkspaceSuperAdmin(workspaceId)
      await commentHelperOperations.remove({
        workspaceId,
        channelId,
        id: helperId,
      })
    },
  )

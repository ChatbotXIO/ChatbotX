"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { commentHelperOperations } from "../lib/operations"

// Removing a helper only deletes its stored token, so it stays available on a
// trial-expired workspace (invariant 14), like the API's DELETE.
export const removeCommentHelperAction = workspaceActionClientAllowExpired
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

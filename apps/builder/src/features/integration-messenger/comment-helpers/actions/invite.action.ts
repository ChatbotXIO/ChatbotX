"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import {
  workspaceActionClient,
  workspaceActionClientAllowExpired,
} from "@/lib/safe-action"
import { commentHelperOperations } from "../lib/operations"

export const createCommentHelperInviteAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async ({ bindArgsParsedInputs: [workspaceId, channelId] }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    return await commentHelperOperations.createInvite({
      workspaceId,
      channelId,
    })
  })

// Revoking only stops a link from working, so it stays available on a
// trial-expired workspace (invariant 14), like the API's DELETE.
export const revokeCommentHelperInviteAction = workspaceActionClientAllowExpired
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(z.object({ inviteId: zodBigintAsString() }))
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, channelId],
      parsedInput: { inviteId },
    }) => {
      await assertWorkspaceSuperAdmin(workspaceId)
      await commentHelperOperations.revokeInvite({
        workspaceId,
        channelId,
        id: inviteId,
      })
    },
  )

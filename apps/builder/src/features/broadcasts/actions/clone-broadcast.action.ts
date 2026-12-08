"use server"

import { broadcastService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { canViewContactEmailAndPhone } from "@/features/contacts/permissions"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import { withBroadcastRestrictedFilterOutcome } from "./broadcast-restricted-filter-outcome"

export const cloneBroadcastAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async (props) => {
    const {
      bindArgsParsedInputs: [workspaceId, broadcastId],
    } = props

    // The service refuses to copy a filter with email/phone conditions the
    // actor may not view (BroadcastRestrictedFilterException); the dialog gets it as an outcome.
    const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
    const canViewEmailAndPhone = userAndWorkspace
      ? canViewContactEmailAndPhone(
          userAndWorkspace.targetWorkspaceMember.permissions,
        )
      : false

    return await withBroadcastRestrictedFilterOutcome(() =>
      broadcastService.cloneBroadcast({
        workspaceId,
        broadcastId,
        canViewEmailAndPhone,
      }),
    )
  })

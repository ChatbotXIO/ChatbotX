"use server"

import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { disconnectZaloPersonalAccount } from "../lib/manage-zalo-personal"

/**
 * Same function as the public `zaloPersonal.delete` procedure. Allowed after
 * a trial expires (invariant 14): disconnecting must always work.
 */
export const disconnectZaloPersonalAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      await disconnectZaloPersonalAccount({ workspaceId, id })
    },
  )

"use server"

import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { disconnectTiktokPersonalAccount } from "../lib/manage-tiktok-personal"

/**
 * Same function as the public `tiktokPersonal.delete` procedure. Allowed after
 * a trial expires (invariant 14): disconnecting must always work. Channel
 * admins only, like the API: membership alone cannot drop a session.
 */
export const disconnectTiktokPersonalAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      await assertWorkspaceSuperAdmin(workspaceId)
      await disconnectTiktokPersonalAccount({ workspaceId, id })
    },
  )

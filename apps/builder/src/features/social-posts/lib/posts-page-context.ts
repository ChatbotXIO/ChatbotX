import type { PermissionsInput } from "@chatbotx.io/business/workspace-member/permissions"
import { notFound } from "next/navigation"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { getWorkspaceBlockStateForRender } from "@/lib/workspace-quota"

/**
 * What every Posts page needs before it renders: the caller's membership (404
 * when there is none) and whether the workspace is read-only. A blocked
 * (trial-expired or over-limit) workspace may read but not change; the block
 * state is never blocked when the deployment does not bill.
 */
export const resolvePostsPageContext = async (
  workspaceId: string,
): Promise<{
  permissions: PermissionsInput
  readOnly: boolean
  timezone: string
}> => {
  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    return notFound()
  }
  const { blocked } = await getWorkspaceBlockStateForRender(
    userAndWorkspace.targetWorkspace.ownerId,
  )
  return {
    permissions: userAndWorkspace.targetWorkspaceMember.permissions,
    readOnly: blocked,
    timezone: userAndWorkspace.targetWorkspace.timezone,
  }
}

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import { permissionRequiredException } from "@/lib/auth/permission-required-exception"
import {
  hasWorkspacePermission,
  type PermissionsInput,
  type WorkspacePermissionKey,
} from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"

/**
 * No-query check for callers that already hold the member's permissions
 * (`ctx.workspaceMemberPermissions`). A support session's synthetic membership
 * carries `superAdmin: true`, so it passes.
 */
export async function assertSuperAdminPermission(
  permissions: PermissionsInput,
): Promise<void> {
  if (!hasWorkspacePermission(permissions, "superAdmin")) {
    const t = await getTranslations()
    throw new ChatbotXException(t("errors.superAdminRequired"))
  }
}

/** Whether the signed-in user is a super admin of `workspaceId` (a non-member is not). Lookup errors propagate. */
export async function isWorkspaceSuperAdmin(
  workspaceId: string,
): Promise<boolean> {
  const currentUserAndTargetWorkspace =
    await getCurrentUserAndTargetWorkspace(workspaceId)
  return hasWorkspacePermission(
    currentUserAndTargetWorkspace?.targetWorkspaceMember.permissions ?? {},
    "superAdmin",
  )
}

export async function assertWorkspaceSuperAdmin(
  workspaceId: string,
): Promise<void> {
  if (!(await isWorkspaceSuperAdmin(workspaceId))) {
    const t = await getTranslations()
    throw new ChatbotXException(t("errors.superAdminRequired"))
  }
}

/** The member must hold `key` (a super admin always does); for a permission that depends on the input, which a safe-action or oRPC middleware cannot see. */
export async function assertWorkspacePermission(
  workspaceId: string,
  key: WorkspacePermissionKey,
): Promise<void> {
  const currentUserAndTargetWorkspace =
    await getCurrentUserAndTargetWorkspace(workspaceId)

  if (
    !hasWorkspacePermission(
      currentUserAndTargetWorkspace?.targetWorkspaceMember.permissions ?? {},
      key,
    )
  ) {
    throw await permissionRequiredException()
  }
}

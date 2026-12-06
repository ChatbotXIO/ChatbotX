import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import {
  hasWorkspacePermission,
  type PermissionsInput,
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

export async function assertWorkspaceSuperAdmin(
  workspaceId: string,
): Promise<void> {
  const currentUserAndTargetWorkspace =
    await getCurrentUserAndTargetWorkspace(workspaceId)

  await assertSuperAdminPermission(
    currentUserAndTargetWorkspace?.targetWorkspaceMember.permissions ?? {},
  )
}

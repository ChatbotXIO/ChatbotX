"use server"

import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import {
  buildContactPermissionScope,
  type ContactPermissionScope,
} from "@/features/contacts/permissions"
import {
  hasConversionsReadAccess,
  hasWorkspacePermission,
  type PermissionsInput,
  type WorkspacePermissionKey,
} from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { enforceWorkspaceNotScheduledForDeletionFromRequest } from "@/lib/workspace/require-not-scheduled-for-deletion"

type WorkspaceAccess = NonNullable<
  Awaited<ReturnType<typeof getCurrentUserAndTargetWorkspace>>
>

/** 404s unless the current user is a member of the workspace; `canManage` is `superAdmin`. */
async function requireWorkspaceMember(workspaceId: string) {
  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    notFound()
  }
  const canManage = hasWorkspacePermission(
    userAndWorkspace.targetWorkspaceMember.permissions,
    "superAdmin",
  )
  return { userAndWorkspace, canManage }
}

/**
 * 404s unless the current user is a member of the workspace whose permissions
 * satisfy `canAccess`, and returns that membership so a page does not look it
 * up a second time. Every page guard below passes one pure predicate from
 * `@chatbotx.io/business/workspace-member/permissions`.
 */
async function requireWorkspaceAccess(
  workspaceId: string,
  canAccess: (permissions: PermissionsInput) => boolean,
): Promise<WorkspaceAccess> {
  const { userAndWorkspace, canManage } =
    await requireWorkspaceMember(workspaceId)
  if (!canAccess(userAndWorkspace.targetWorkspaceMember.permissions)) {
    notFound()
  }

  await enforceWorkspaceNotScheduledForDeletionFromRequest(
    userAndWorkspace.targetWorkspace,
    canManage,
  )
  return userAndWorkspace
}

/** 404s unless the current user is a member of the workspace holding `key`. */
export async function requireWorkspacePermission(
  workspaceId: string,
  key: WorkspacePermissionKey,
): Promise<WorkspaceAccess> {
  return await requireWorkspaceAccess(workspaceId, (permissions) =>
    hasWorkspacePermission(permissions, key),
  )
}

/** Conversions pages: `analytics` or `conversions` (or `superAdmin`) reads. */
export async function requireConversionsReadAccess(
  workspaceId: string,
): Promise<WorkspaceAccess> {
  return await requireWorkspaceAccess(workspaceId, hasConversionsReadAccess)
}

export async function requireContactsAccess(
  workspaceId: string,
): Promise<ContactPermissionScope> {
  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  const contactScope = userAndWorkspace
    ? buildContactPermissionScope({
        permissions: userAndWorkspace.targetWorkspaceMember.permissions,
        userId: userAndWorkspace.user.id,
      })
    : null

  if (!(userAndWorkspace && contactScope)) {
    notFound()
  }

  await enforceWorkspaceNotScheduledForDeletionFromRequest(
    userAndWorkspace.targetWorkspace,
    hasWorkspacePermission(
      userAndWorkspace.targetWorkspaceMember.permissions,
      "superAdmin",
    ),
  )

  return contactScope
}

export async function resolveGuardedWorkspaceId(
  params: Promise<{ workspaceId: string }>,
  key: WorkspacePermissionKey,
): Promise<string> {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  await requireWorkspacePermission(workspaceId, key)
  return workspaceId
}

type MemberGuardedWorkspace = {
  workspaceId: string
  /** True for a super admin, including a support session's synthetic member. */
  canManage: boolean
}

/**
 * 404s unless the current user is a member of the workspace (any permission),
 * and reports whether they may also change things (`superAdmin`). For surfaces
 * every member can see but only a super admin can edit.
 */
export async function resolveMemberGuardedWorkspace(
  params: Promise<{ workspaceId: string }>,
): Promise<MemberGuardedWorkspace> {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { userAndWorkspace, canManage } =
    await requireWorkspaceMember(workspaceId)
  await enforceWorkspaceNotScheduledForDeletionFromRequest(
    userAndWorkspace.targetWorkspace,
    canManage,
  )
  return { workspaceId, canManage }
}

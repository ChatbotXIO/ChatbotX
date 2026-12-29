import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import {
  platformAdminRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import type {
  UserModel,
  WorkspaceMemberModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { workspaceService } from "../workspace/service"
import { workspaceMemberService } from "../workspace-member/service"
import {
  isSupportSessionAllowed,
  resolveWorkspaceMembership,
} from "../workspace-member/synthetic"

/**
 * The single entry point every auth gate calls to resolve "does this user
 * have access to this workspace, and with what permissions". A real member's
 * workspace comes attached; a platform-support caller has no row, so the
 * workspace is fetched separately — read uncached so `disable()` ends a
 * session on the very next request even if cache invalidation failed —
 * before checking `isSupportAccessEnabled`. Returns `undefined` when the
 * caller has no access at all. See docs/support-access.md.
 */
export async function resolveWorkspaceAccess<
  TMember extends { userId: string; permissions: WorkspaceMemberPermissions },
>(props: {
  realMember: (TMember & { workspace?: WorkspaceModel }) | undefined
  workspaceId: string
  user: Pick<UserModel, "id" | "email">
}): Promise<
  | {
      workspace: WorkspaceModel
      member: TMember | WorkspaceMemberModel
      isSupportSession: boolean
    }
  | undefined
> {
  const { realMember, workspaceId, user } = props

  const workspace =
    realMember?.workspace ??
    (await workspaceService.findForAuth({ id: workspaceId }))
  if (!workspace) {
    return
  }

  const member = await resolveWorkspaceMembership({
    realMember,
    workspace,
    user,
  })
  if (!member) {
    return
  }

  return { workspace, member, isSupportSession: !realMember }
}

/**
 * Boolean convenience for gates that only need a yes/no answer (e.g. the
 * OAuth channel-connect callback), not the resolved workspace/member.
 * Composes `workspaceMemberService.findMembership` +
 * `resolveWorkspaceAccess` — no new query shapes.
 */
export async function hasWorkspaceAccess(props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email">
}): Promise<boolean> {
  const { workspaceId, user } = props

  const realMember = await workspaceMemberService.findMembership({
    workspaceId,
    userId: user.id,
  })

  const access = await resolveWorkspaceAccess({ realMember, workspaceId, user })
  return !!access
}

/**
 * True when `userId` (who has no membership row) holds a platform-support
 * session on the workspace: platform staff while the owner's consent window is
 * open (or consent is not required). Everything is read on `tx`, and the
 * workspace row is locked `FOR SHARE`, so turning the window off either commits
 * before this reads it or waits for the caller's transaction and then turns off
 * what it wrote. The same rule as `resolveWorkspaceMembership`, for a caller
 * that needs it inside a transaction.
 */
export async function hasSupportAdminAccess(props: {
  workspaceId: string
  userId: string
  tx: DatabaseClient
  /** Read before the transaction opened: the policy may read the license from the database. */
  supportConsentRequired: boolean
}): Promise<boolean> {
  const { workspaceId, userId, tx, supportConsentRequired } = props
  const workspace = await workspaceRepository.lockSupportAccessWindow(
    { workspaceId },
    tx,
  )
  if (!workspace) {
    return false
  }
  return await isSupportSessionAllowed({
    workspace,
    isPlatformAdmin: !!(await platformAdminRepository.findForAuth(userId, tx)),
    supportConsentRequired: () => supportConsentRequired,
  })
}

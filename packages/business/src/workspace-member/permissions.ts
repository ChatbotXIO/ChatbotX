import type {
  FolderType,
  WorkspaceMemberPermissions,
} from "@chatbotx.io/database/partials"

/**
 * Every `WorkspaceMemberPermissions` flag set to `true`. Used by the
 * superAdmin-invite helper and by the synthetic platform-support membership
 * (`buildSupportMembership` in `./synthetic.ts`) — both need a full-access
 * permission set with no read-only mode.
 */
export const FULL_WORKSPACE_MEMBER_PERMISSIONS: WorkspaceMemberPermissions =
  Object.freeze({
    superAdmin: true,
    editConversationIntelligence: true,
    verifyConversationCommitments: true,
    viewConversationEvaluations: true,
    customizeConversationReports: true,
    exportConversationReports: true,
    analytics: true,
    flows: true,
    contacts: true,
    onlyAssignedContacts: true,
    emailAndPhone: true,
    broadcast: true,
    ecommerce: true,
    triggers: true,
    webhooks: true,
    conversions: true,
    ads: true,
  })

/**
 * Lives in the business layer so `whatsapp-call/voip-call-service.ts` can
 * reuse the ONE permission rule instead of duplicating it. `permissions`
 * accepts a possibly-partial object (the jsonb column defaults to `{}`) so a
 * missing key fails closed, never open.
 */
export type PermissionsInput =
  | WorkspaceMemberPermissions
  | Record<string, unknown>

export type WorkspacePermissionKey = keyof WorkspaceMemberPermissions

export function hasWorkspacePermission(
  permissions: PermissionsInput,
  key: WorkspacePermissionKey,
): boolean {
  return permissions.superAdmin === true || permissions[key] === true
}

/** True when the member holds at least one of `keys` (`superAdmin` always does). */
export function hasAnyWorkspacePermission(
  permissions: PermissionsInput,
  keys: readonly WorkspacePermissionKey[],
): boolean {
  return keys.some((key) => hasWorkspacePermission(permissions, key))
}

/** Shared "Contacts / Inbox" access rule: full contacts access OR
 * assigned-only access; superAdmin bypasses via `hasWorkspacePermission`. */
export function hasContactsAccess(permissions: PermissionsInput): boolean {
  return (
    hasWorkspacePermission(permissions, "contacts") ||
    hasWorkspacePermission(permissions, "onlyAssignedContacts")
  )
}

/**
 * Who may read the Conversions section (Overview, Events, Destinations,
 * Sources): the people who read analytics, plus the ones who run conversions.
 * Sending, importing and rules need the `conversions` key itself.
 */
export function hasConversionsReadAccess(
  permissions: PermissionsInput,
): boolean {
  return (
    hasWorkspacePermission(permissions, "analytics") ||
    hasWorkspacePermission(permissions, "conversions")
  )
}

/**
 * Who may read the Ads section's reports (Overview, Ads, Conversions,
 * Connections): the members who manage ads (`ads`) and the ones who read
 * analytics. Every Ads action (connect, create, retarget, export) needs the
 * `ads` key itself; `superAdmin` passes both.
 */
export function hasAdsReadAccess(permissions: PermissionsInput): boolean {
  return hasAnyWorkspacePermission(permissions, ["ads", "analytics"])
}

/**
 * Who may read and change leads in the builder: the members who manage ads (`ads`), see
 * contacts' email and phone (`emailAndPhone`: a lead's answers are exactly that) and are not
 * limited to their assigned contacts (a lead has no owner to scope by). Workspace API tokens are
 * workspace-wide by their own rule. `superAdmin` passes.
 */
export function hasLeadDataAccess(permissions: PermissionsInput): boolean {
  return (
    hasWorkspacePermission(permissions, "ads") &&
    hasWorkspacePermission(permissions, "emailAndPhone") &&
    (permissions.superAdmin === true ||
      permissions.onlyAssignedContacts !== true)
  )
}

/**
 * Folder types that belong to a permission-gated section. A folder of any
 * other type keeps its existing workspace-member-only access, so this lists
 * only the types whose section has its own key.
 */
const FOLDER_TYPE_PERMISSION: Partial<
  Record<FolderType, WorkspacePermissionKey>
> = {
  trigger: "triggers",
  webhook: "webhooks",
}

/** The one rule for reading or changing a folder of `folderType`. */
export function hasFolderTypeAccess(
  permissions: PermissionsInput,
  folderType: FolderType,
): boolean {
  const key = FOLDER_TYPE_PERMISSION[folderType]
  return key === undefined || hasWorkspacePermission(permissions, key)
}

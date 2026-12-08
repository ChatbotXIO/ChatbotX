import { FULL_WORKSPACE_MEMBER_PERMISSIONS } from "@chatbotx.io/business/workspace-member/permissions"
import {
  type WorkspaceMemberNotificationTypes,
  type WorkspaceMemberPermissions,
  type WorkspaceMemberPermissionsInput,
  workspaceMemberPermissionsSchema,
} from "@chatbotx.io/database/partials"

export function getSuperAdminPermissions(): WorkspaceMemberPermissions {
  return { ...FULL_WORKSPACE_MEMBER_PERMISSIONS }
}

/**
 * A stored row can predate keys added later, and a super admin's row never had
 * them switched on. The form shows (and saves) the full set for a super admin
 * and `false` for a key a regular member never held.
 */
export function toFormPermissions(
  stored: WorkspaceMemberPermissionsInput,
): WorkspaceMemberPermissions {
  return stored.superAdmin
    ? getSuperAdminPermissions()
    : workspaceMemberPermissionsSchema.parse(stored)
}

export function normalizeContactsPermissions(
  permissions: WorkspaceMemberPermissions,
): WorkspaceMemberPermissions {
  return {
    ...permissions,
    onlyAssignedContacts: permissions.contacts
      ? false
      : permissions.onlyAssignedContacts,
  }
}

export function isEnableAtLeastOneNotification(
  notificationTypes: Partial<WorkspaceMemberNotificationTypes>,
) {
  return (
    notificationTypes.notifyAdmin ||
    notificationTypes.newMessageToHuman ||
    notificationTypes.newOrder ||
    notificationTypes.postFailed ||
    notificationTypes.postNeedsReview ||
    notificationTypes.publishConnection
  )
}

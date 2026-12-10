import {
  hasWorkspacePermission,
  workspaceMemberService,
} from "@chatbotx.io/business"
import type { WorkspaceMemberNotificationTypes } from "@chatbotx.io/database/partials"

const MAX_BODY_LENGTH = 140

/**
 * The members who turned the post push `setting` on AND may open the Posts
 * page (`broadcast`; super admins have every permission). A row stored before
 * the setting existed has no key for it, which counts as off.
 */
export const resolvePostRecipientUserIds = async (
  workspaceId: string,
  setting: keyof WorkspaceMemberNotificationTypes,
): Promise<string[]> => {
  const members = await workspaceMemberService.listByWorkspaceId({
    workspaceId,
  })
  return members
    .filter(
      (member) =>
        member.notificationTypes?.[setting] === true &&
        hasWorkspacePermission(member.permissions ?? {}, "broadcast"),
    )
    .map((member) => member.userId)
}

/** A post push body, cut to what a lock screen shows. */
export const truncatePostPushBody = (text: string): string =>
  text.length > MAX_BODY_LENGTH
    ? `${text.slice(0, MAX_BODY_LENGTH - 1)}…`
    : text

import {
  isWorkspaceScheduledForDeletion,
  workspaceService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { checkWorkspaceOwnerAccess } from "@/lib/workspace/authorize-workspace-access"

/** The outcome both the connect start and the OAuth callback report. */
export const COMMENT_HELPER_WORKSPACE_LOCKED = "workspaceLocked"

/**
 * Why the workspace may not add or reconnect a helper account right now, or
 * `null` when it may: the same gates `workspaceActionClient` applies to every
 * write (deletion scheduled, owner trial expired or over its limit).
 *
 * The OAuth callback is a raw route outside those gates, and a login can be
 * finished long after it started, so the workspace is re-read uncached here
 * right before a token would be stored.
 */
export async function findCommentHelperWriteBlock(
  workspaceId: string,
): Promise<string | null> {
  const workspace = await workspaceService.findForAuth({ id: workspaceId })
  if (!workspace || isWorkspaceScheduledForDeletion(workspace)) {
    return "workspaceScheduledDeletion"
  }
  return await checkWorkspaceOwnerAccess({ ownerId: workspace.ownerId })
}

/** Throws (403 `workspaceLocked`) when `findCommentHelperWriteBlock` finds a reason. */
export async function assertCommentHelperWritable(
  workspaceId: string,
): Promise<void> {
  const reason = await findCommentHelperWriteBlock(workspaceId)
  if (reason) {
    throw new ChatbotXException(
      `Helper accounts cannot be added right now (${reason})`,
      COMMENT_HELPER_WORKSPACE_LOCKED,
      403,
    )
  }
}

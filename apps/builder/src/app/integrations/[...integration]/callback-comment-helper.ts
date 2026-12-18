import { facebookPageHelperAccountService } from "@chatbotx.io/business"
import { withAuditContext } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  CommentHelperConnectError,
  fetchCommentHelperPageToken,
} from "@chatbotx.io/integration-messenger"
import { COMMENT_HELPER_RESULT_PARAM } from "@/features/integration-messenger/comment-helpers/lib/paths"
import {
  COMMENT_HELPER_WORKSPACE_LOCKED,
  findCommentHelperWriteBlock,
} from "@/features/integration-messenger/comment-helpers/lib/write-gate"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { logger } from "@/lib/log"
import { consumeOAuthNonce } from "@/lib/oauth-state-nonce"

/** What the Comment helpers tab shows after the login returns. */
export type CommentHelperConnectOutcome =
  | "connected"
  | "sessionExpired"
  | "notPageMember"
  | "missingPageTask"
  | "helperAccountLimitReached"
  | typeof COMMENT_HELPER_WORKSPACE_LOCKED
  | "failed"

export const buildCommentHelperRedirectUrl = (
  referer: string,
  outcome: CommentHelperConnectOutcome,
): string => {
  const url = new URL(referer)
  url.searchParams.set(COMMENT_HELPER_RESULT_PARAM, outcome)
  return url.toString()
}

/**
 * Finishes a helper account's login for one Messenger page.
 *
 * `state` is attacker-forgeable, so before any Facebook call this proves: the
 * browser holds the single-use nonce issued when the login started, the
 * caller is a super admin of the workspace, and the workspace may still be
 * written to (not pending deletion, owner not blocked). The page is then re-read from the
 * workspace (`connect` 404s for a channel of another workspace), and only the
 * token of that page, from the helper's own page list, is stored. The helper's
 * user token is never stored.
 *
 * Returns `"notFound"` for a malformed state or a non-admin.
 */
export async function completeCommentHelperConnect(input: {
  state: { helperChannelId?: string; nonce?: string }
  workspaceId: string
  userId: string
  credentialConfig: { clientId: string; clientSecret: string; version?: string }
  callbackUrl: string
  code: string
  request: { ipAddress: string; userAgent: string | undefined }
}): Promise<CommentHelperConnectOutcome | "notFound"> {
  const { state, workspaceId, userId } = input
  const channelId = state.helperChannelId
  if (!(channelId && state.nonce)) {
    return "notFound"
  }
  if (!(await consumeOAuthNonce(state.nonce))) {
    logger.info(
      { workspaceId, userId },
      "comment helper OAuth callback without the matching nonce cookie",
    )
    return "sessionExpired"
  }
  try {
    await assertWorkspaceSuperAdmin(workspaceId)
  } catch {
    return "notFound"
  }
  // A raw route outside `workspaceActionClient`: apply its write gates here,
  // before the code is exchanged, so a login finished after the trial ended or
  // after deletion was scheduled stores nothing.
  const writeBlock = await findCommentHelperWriteBlock(workspaceId)
  if (writeBlock) {
    logger.info(
      { workspaceId, userId, reason: writeBlock },
      "comment helper OAuth callback refused: workspace is read-only",
    )
    return COMMENT_HELPER_WORKSPACE_LOCKED
  }

  try {
    const page = await facebookPageHelperAccountService.requirePage({
      workspaceId,
      channelId,
    })
    const helper = await fetchCommentHelperPageToken({
      settings: input.credentialConfig,
      code: input.code,
      redirectUrl: input.callbackUrl,
      pageId: page.pageId,
    })
    await withAuditContext(
      {
        userId,
        workspaceId,
        ipAddress: input.request.ipAddress,
        userAgent: input.request.userAgent,
      },
      () =>
        facebookPageHelperAccountService.connect({
          workspaceId,
          channelId,
          pageId: page.pageId,
          facebookUserId: helper.facebookUserId,
          facebookUserName: helper.facebookUserName,
          pageAccessToken: helper.pageAccessToken,
        }),
    )
    return "connected"
  } catch (err) {
    if (err instanceof CommentHelperConnectError) {
      return err.reason
    }
    if (err instanceof ChatbotXException) {
      if (err.httpStatusCode === 404) {
        return "notFound"
      }
      if (err.code === "helperAccountLimitReached") {
        return "helperAccountLimitReached"
      }
    }
    logger.error(
      { err, workspaceId, channelId },
      "Comment helper account connect failed",
    )
    return "failed"
  }
}

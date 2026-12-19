import { facebookPageHelperAccountService } from "@chatbotx.io/business"
import { SYSTEM_ACTOR, withAuditContext } from "@chatbotx.io/business/audit"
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
  | "helperIsPageAdmin"
  | "helperInviteUnusable"
  | "cancelled"
  | typeof COMMENT_HELPER_WORKSPACE_LOCKED
  | "failed"

const KNOWN_CONNECT_REFUSALS = [
  "helperAccountLimitReached",
  "helperIsPageAdmin",
  "helperInviteUnusable",
] as const

/** A service refusal the person can act on, shown as is instead of `failed`. */
const knownConnectRefusal = (
  code: string,
): (typeof KNOWN_CONNECT_REFUSALS)[number] | undefined =>
  KNOWN_CONNECT_REFUSALS.find((refusal) => refusal === code)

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
      const known = knownConnectRefusal(err.code)
      if (known) {
        return known
      }
    }
    logger.error(
      { err, workspaceId, channelId },
      "Comment helper account connect failed",
    )
    return "failed"
  }
}

/**
 * Finishes a login started from an invite link, with no ChatbotX session: the
 * person following the link may have no account at all, and being signed in
 * grants nothing here (it only names them in the audit log).
 *
 * Before any Facebook call this proves: the browser holds the single-use nonce
 * set when "Continue" was pressed, and the invite (looked up by id, never
 * trusted from the state otherwise) is still unused, unrevoked and unexpired.
 * The workspace must still be writable. The invite is spent in the same
 * transaction that stores the account (`connectViaInvite`), so a link adds at
 * most one account.
 */
export async function completeCommentHelperInvite(input: {
  state: { helperInviteId?: string; nonce?: string }
  /** The signed-in ChatbotX user, if any: audit attribution only. */
  actorUserId: string | undefined
  credentialConfig: (workspaceId: string) => Promise<{
    config: { clientId: string; clientSecret: string; version?: string }
    callbackUrl: string
  } | null>
  code: string
  request: { ipAddress: string; userAgent: string | undefined }
}): Promise<CommentHelperConnectOutcome> {
  const inviteId = input.state.helperInviteId
  if (!(inviteId && input.state.nonce)) {
    return "failed"
  }
  if (!(await consumeOAuthNonce(input.state.nonce))) {
    return "sessionExpired"
  }
  const found =
    await facebookPageHelperAccountService.findUsableInviteById(inviteId)
  if (!found) {
    return "helperInviteUnusable"
  }
  const { invite, page } = found
  if (await findCommentHelperWriteBlock(invite.workspaceId)) {
    return COMMENT_HELPER_WORKSPACE_LOCKED
  }
  const credential = await input.credentialConfig(invite.workspaceId)
  if (!credential) {
    return "failed"
  }

  try {
    const helper = await fetchCommentHelperPageToken({
      settings: credential.config,
      code: input.code,
      redirectUrl: credential.callbackUrl,
      pageId: page.pageId,
    })
    await withAuditContext(
      {
        userId: input.actorUserId ?? SYSTEM_ACTOR,
        workspaceId: invite.workspaceId,
        ipAddress: input.request.ipAddress,
        userAgent: input.request.userAgent,
        source: "helperInvite",
      },
      () =>
        facebookPageHelperAccountService.connectViaInvite({
          inviteId: invite.id,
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
      const known = knownConnectRefusal(err.code)
      if (known) {
        return known
      }
    }
    logger.error(
      { err, workspaceId: invite.workspaceId, inviteId },
      "Comment helper invite connect failed",
    )
    return "failed"
  }
}

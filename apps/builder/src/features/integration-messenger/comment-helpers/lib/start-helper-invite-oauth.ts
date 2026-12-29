import {
  facebookPageHelperAccountService,
  platformCredentialService,
  workspaceService,
} from "@chatbotx.io/business"
import { generateCommentHelperAuthUrl } from "@chatbotx.io/integration-messenger"
import { redirect } from "next/navigation"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { withOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import {
  COMMENT_HELPER_INVITE_OAUTH_FLOW,
  COMMENT_HELPER_RESULT_PARAM,
  HELPER_INVITE_RESULT_PATH,
} from "./paths"
import {
  COMMENT_HELPER_WORKSPACE_LOCKED,
  findCommentHelperWriteBlock,
} from "./write-gate"

const MESSENGER_CALLBACK_PATH = "/integrations/messenger/callback"

const resultUrl = async (outcome?: string) => {
  const url = new URL(HELPER_INVITE_RESULT_PATH, await getOriginUrlFromHeader())
  if (outcome) {
    url.searchParams.set(COMMENT_HELPER_RESULT_PARAM, outcome)
  }
  return url.toString()
}

/**
 * Sends the person who opened an invite link to the Facebook login, without a
 * ChatbotX session: the link token is the credential. It is re-checked here
 * (unused, not revoked, not expired, workspace still writable), then the
 * `state` carries only the invite id and a single-use nonce that is also set
 * as an httpOnly cookie, never the token itself, since Facebook sees the state.
 */
export async function startHelperInviteOAuth(token: string): Promise<never> {
  const found = await facebookPageHelperAccountService.findUsableInvite(token)
  if (!found) {
    return redirect(await resultUrl("helperInviteUnusable"))
  }
  const { invite } = found
  if (await findCommentHelperWriteBlock(invite.workspaceId)) {
    return redirect(await resultUrl(COMMENT_HELPER_WORKSPACE_LOCKED))
  }
  const workspace = await workspaceService.findForAuth({
    id: invite.workspaceId,
  })
  const credential = workspace
    ? await platformCredentialService.resolveForOwner({
        ownerId: await resolveOwnerForWorkspace(workspace),
        type: "messenger",
      })
    : null
  if (!credential) {
    return redirect(await resultUrl("failed"))
  }

  return redirect(
    generateCommentHelperAuthUrl({
      clientId: credential.config.clientId,
      version: credential.config.version,
      redirectUrl: await buildProviderCallbackUrl(
        credential,
        MESSENGER_CALLBACK_PATH,
      ),
      stateParams: await withOAuthNonce(MESSENGER_CALLBACK_PATH, {
        flow: COMMENT_HELPER_INVITE_OAUTH_FLOW,
        referer: await resultUrl(),
        helperInviteId: invite.id,
        // Bound with the invite: the callback refuses an invite of another
        // workspace than the one the login started for.
        workspaceId: invite.workspaceId,
      }),
    }),
  )
}

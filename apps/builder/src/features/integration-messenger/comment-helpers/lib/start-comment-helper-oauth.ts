import {
  facebookPageHelperAccountService,
  platformCredentialService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { generateCommentHelperAuthUrl } from "@chatbotx.io/integration-messenger"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { withOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { COMMENT_HELPER_OAUTH_FLOW, commentHelpersTabPath } from "./paths"
import { assertCommentHelperWritable } from "./write-gate"

const MESSENGER_CALLBACK_PATH = "/integrations/messenger/callback"

/**
 * Sends a workspace super admin to the Facebook login of a helper account for
 * one Messenger page. The login lands on the Messenger callback (the only
 * registered redirect_uri), which stores only that page's token — see
 * `completeCommentHelperConnect`.
 *
 * The `state` carries a single-use nonce that is also set as an httpOnly
 * cookie, so only the browser that started the login can finish it.
 */
export async function startCommentHelperOAuth(input: {
  workspace: WorkspaceModel
  channelId: string
  reconnect: boolean
}): Promise<never> {
  const { workspace, channelId } = input
  await assertWorkspaceSuperAdmin(workspace.id)
  await assertCommentHelperWritable(workspace.id)
  await facebookPageHelperAccountService.assertCanStartConnect({
    workspaceId: workspace.id,
    channelId,
    reconnect: input.reconnect,
  })

  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveOwnerForWorkspace(workspace),
    type: "messenger",
  })
  if (!credential) {
    const t = await getTranslations()
    throw new ChatbotXException(t("messenger.commentHelpers.appNotConfigured"))
  }

  const redirectUrl = await buildProviderCallbackUrl(
    credential,
    MESSENGER_CALLBACK_PATH,
  )
  const referer = new URL(
    commentHelpersTabPath(workspace.id, channelId),
    await getOriginUrlFromHeader(),
  ).toString()

  return redirect(
    generateCommentHelperAuthUrl({
      clientId: credential.config.clientId,
      version: credential.config.version,
      redirectUrl,
      stateParams: await withOAuthNonce(MESSENGER_CALLBACK_PATH, {
        flow: COMMENT_HELPER_OAUTH_FLOW,
        referer,
        workspaceId: workspace.id,
        helperChannelId: channelId,
      }),
    }),
  )
}

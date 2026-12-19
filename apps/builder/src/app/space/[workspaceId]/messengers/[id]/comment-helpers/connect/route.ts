import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"
import {
  COMMENT_HELPER_RESULT_PARAM,
  commentHelpersTabPath,
} from "@/features/integration-messenger/comment-helpers/lib/paths"
import { startCommentHelperOAuth } from "@/features/integration-messenger/comment-helpers/lib/start-comment-helper-oauth"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"

export const runtime = "nodejs"

/**
 * Starts the Facebook login of a comment helper account for one Messenger page
 * (`?reconnect=1` refreshes an account the page already has). This is the link
 * `messengerChannels.getCommentHelperConnectLink` hands out: the login has to
 * run in the person's own browser, signed in as a workspace super admin.
 *
 * Nothing is written here: it only sets the OAuth nonce cookie and redirects.
 * A refusal (page full, app not configured) lands back on the tab with the
 * reason, instead of an error page.
 */
export async function GET(
  request: Request,
  props: { params: Promise<{ workspaceId: string; id: string }> },
) {
  const params = await props.params
  const workspaceId = getIdFromParams(params, "workspaceId")
  const channelId = getIdFromParams(params, "id")
  if (!(workspaceId && channelId)) {
    notFound()
  }
  const access = await requireWorkspacePermission(workspaceId, "superAdmin")
  const reconnect = new URL(request.url).searchParams.get("reconnect") === "1"

  try {
    return await startCommentHelperOAuth({
      workspace: access.targetWorkspace,
      channelId,
      reconnect,
    })
  } catch (error) {
    if (error instanceof ChatbotXException) {
      if (error.httpStatusCode === 404) {
        notFound()
      }
      const target = new URL(
        commentHelpersTabPath(workspaceId, channelId),
        request.url,
      )
      target.searchParams.set(COMMENT_HELPER_RESULT_PARAM, error.code)
      redirect(`${target.pathname}${target.search}`)
    }
    throw error
  }
}

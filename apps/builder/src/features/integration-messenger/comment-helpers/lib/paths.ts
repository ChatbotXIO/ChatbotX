/** The Messenger channel tab that lists the page's comment helper accounts. */
export const commentHelpersTabPath = (workspaceId: string, channelId: string) =>
  `/space/${workspaceId}/messengers/${channelId}/comment-helpers`

/**
 * Opening this (signed in, as a workspace super admin) starts the Facebook
 * login of a helper account. The public API hands it out as the connect link,
 * because the login must run in the person's own browser.
 */
export const commentHelperConnectPath = (
  workspaceId: string,
  channelId: string,
) => `${commentHelpersTabPath(workspaceId, channelId)}/connect`

/** The OAuth `state` flow marker the Messenger callback dispatches on. */
export const COMMENT_HELPER_OAUTH_FLOW = "facebookCommentHelper"

/** Outcome query param the tab reads after the login returns. */
export const COMMENT_HELPER_RESULT_PARAM = "helperConnect"

/** The OAuth `state` flow marker of a login started from an invite link. */
export const COMMENT_HELPER_INVITE_OAUTH_FLOW = "facebookCommentHelperInvite"

/** Public page (no ChatbotX login) an invited person opens. */
export const helperInvitePath = (token: string) =>
  `/integrations/helper-invite/${token}`

/** Public page that shows how an invite login ended (`?helperConnect=`). */
export const HELPER_INVITE_RESULT_PATH = "/integrations/helper-invite/result"

import { DEFAULT_API_VERSION } from "../constants"
import {
  exchangeCodeForToken,
  FACEBOOK_OAUTH_BASE,
  getFacebookUser,
  getUserPagesForPublishing,
} from "./auth"
import { exchangeLongLivedToken } from "./page"

/**
 * Scopes a comment helper account ("nick phụ") grants: enough to read the
 * person's pages (`pages_show_list`) and to answer and like comments as the
 * page. Deliberately small — no messaging, ads or business management.
 */
export const COMMENT_HELPER_SCOPES = [
  "pages_show_list",
  "pages_manage_engagement",
  "pages_read_engagement",
  "pages_read_user_content",
]

/**
 * Page tasks that allow answering comments as the page. `MODERATE` is the one
 * `pages_manage_engagement` asks for; `MANAGE` (full control) includes it.
 */
const COMMENT_HELPER_PAGE_TASKS = new Set(["MODERATE", "MANAGE"])

export const commentHelperConnectErrorReasons = [
  "notPageMember",
  "missingPageTask",
] as const
export type CommentHelperConnectErrorReason =
  (typeof commentHelperConnectErrorReasons)[number]

/** The helper's login worked, but its account cannot answer this page's comments. */
export class CommentHelperConnectError extends Error {
  readonly reason: CommentHelperConnectErrorReason

  constructor(reason: CommentHelperConnectErrorReason) {
    super(
      reason === "notPageMember"
        ? "This Facebook account has no role on the page"
        : "This Facebook account's page role cannot manage comments",
    )
    this.name = "CommentHelperConnectError"
    this.reason = reason
  }
}

/**
 * Login dialog for a helper account. `auth_type=rerequest` so a permission the
 * person declined before is asked again instead of silently left out.
 */
export function generateCommentHelperAuthUrl({
  clientId,
  version = DEFAULT_API_VERSION,
  redirectUrl,
  stateParams,
}: {
  clientId: string
  version?: string
  redirectUrl: string
  stateParams: Record<string, unknown>
}): string {
  const params = new URLSearchParams({
    auth_type: "rerequest",
    client_id: clientId,
    redirect_uri: redirectUrl,
    scope: COMMENT_HELPER_SCOPES.join(","),
    response_type: "code",
    state: Buffer.from(JSON.stringify(stateParams)).toString("base64"),
  })
  return `${FACEBOOK_OAUTH_BASE}/${version}/dialog/oauth?${params.toString()}`
}

export type CommentHelperPageToken = {
  facebookUserId: string
  facebookUserName: string
  /** Derived from a long-lived user token, so it does not expire on its own. */
  pageAccessToken: string
}

/**
 * Turns the helper's login `code` into the page token of `pageId` from that
 * person's own page list. Throws `CommentHelperConnectError` when the person
 * has no role on the page, or a role that cannot manage comments. The user
 * token itself is never returned or stored.
 */
export async function fetchCommentHelperPageToken(input: {
  settings: { clientId: string; clientSecret: string; version?: string }
  code: string
  redirectUrl: string
  pageId: string
}): Promise<CommentHelperPageToken> {
  const version = input.settings.version ?? DEFAULT_API_VERSION
  const shortLivedToken = await exchangeCodeForToken(
    input.settings,
    input.code,
    input.redirectUrl,
  )
  const userToken = await exchangeLongLivedToken(
    input.settings,
    shortLivedToken,
  )
  const [user, pages] = await Promise.all([
    getFacebookUser(userToken, version),
    getUserPagesForPublishing(userToken, version),
  ])
  const page = pages.find((candidate) => candidate.id === input.pageId)
  if (!page?.access_token) {
    throw new CommentHelperConnectError("notPageMember")
  }
  const canModerate = (page.tasks ?? []).some((task) =>
    COMMENT_HELPER_PAGE_TASKS.has(task),
  )
  if (!canModerate) {
    throw new CommentHelperConnectError("missingPageTask")
  }
  return {
    facebookUserId: user.id,
    facebookUserName: user.name,
    pageAccessToken: page.access_token,
  }
}

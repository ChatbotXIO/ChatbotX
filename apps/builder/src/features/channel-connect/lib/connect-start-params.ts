/** Query param: skip the reuse of an already-granted authorization and open the provider's consent dialog. */
export const FORCE_OAUTH_PARAM = "forceOAuth"
/** Query param: the picker session that "Add more" leaves, cancelled once the new start begins. */
export const REPLACES_SESSION_PARAM = "replacesSession"

/** Whether a start request (or the page forwarding to one) asked for the consent dialog. */
export const isForceOAuth = (value: string | null | undefined): boolean =>
  value === "1"

/**
 * A channel's start route URL. `forceOAuth` sends the person through the
 * consent dialog instead of reusing a granted authorization; `replacesSessionId`
 * names the picker session that start replaces.
 */
export function getStartHref(input: {
  startPath: string
  workspaceId?: string | null
  forceOAuth?: boolean
  replacesSessionId?: string
}): string {
  const query = new URLSearchParams()
  if (input.workspaceId) {
    query.set("workspaceId", input.workspaceId)
  }
  if (input.forceOAuth) {
    query.set(FORCE_OAUTH_PARAM, "1")
  }
  if (input.replacesSessionId) {
    query.set(REPLACES_SESSION_PARAM, input.replacesSessionId)
  }
  const search = query.toString()
  return search ? `${input.startPath}?${search}` : input.startPath
}

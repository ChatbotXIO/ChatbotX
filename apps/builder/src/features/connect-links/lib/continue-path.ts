import type { ConnectLinkModel } from "@chatbotx.io/database/types"

const CONNECT_LINK_CONTINUE_PATH = "/connect-link/continue"

/**
 * Where the browser goes back to the continue page. An attempt of a standing
 * link carries its own id (`linkId`), so a tab left over from an earlier
 * attempt can tell it is stale and a turned-off link is told apart from a
 * one-off link; a one-off link has no such id.
 */
export const continueReturnPath = (
  linkId: string | undefined,
  error?: string,
): string => {
  const params = new URLSearchParams()
  if (linkId) {
    params.set("link", linkId)
  }
  if (error) {
    params.set("error", error)
  }
  const query = params.toString()
  return query
    ? `${CONNECT_LINK_CONTINUE_PATH}?${query}`
    : CONNECT_LINK_CONTINUE_PATH
}

export const connectLinkContinuePath = (
  link: Pick<ConnectLinkModel, "id" | "bundleId">,
  error?: string,
): string => continueReturnPath(link.bundleId ? link.id : undefined, error)

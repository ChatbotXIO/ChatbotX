import { type MediaTokenClaims, signMediaToken } from "@chatbotx.io/encryption"
import { resolveWorkspaceAppUrl } from "../platform/settings"

type AvatarProxyKind = Extract<
  MediaTokenClaims["kind"],
  "destinationAvatar" | "postAuthorAvatar"
>

/** The builder route that serves each kind of on-view picture. */
const AVATAR_PROXY_PATHS: Record<AvatarProxyKind, string> = {
  destinationAvatar: "/media/destination-avatar",
  postAuthorAvatar: "/media/post-author-avatar",
}

/**
 * The URL of an on-view picture route for each ref (the twin of the contact
 * avatar proxy URL): a signed, expiring media token on the workspace's own
 * (white-label) origin. The token names the ref and workspace only.
 */
const buildAvatarProxyUrls = async (input: {
  kind: AvatarProxyKind
  refIds: readonly string[]
  workspaceId: string
}): Promise<Map<string, string>> => {
  const urls = new Map<string, string>()
  if (input.refIds.length === 0) {
    return urls
  }
  const appUrl = await resolveWorkspaceAppUrl({
    workspaceId: input.workspaceId,
  })
  for (const refId of input.refIds) {
    const token = await signMediaToken({
      kind: input.kind,
      refId,
      workspaceId: input.workspaceId,
    })
    urls.set(
      refId,
      new URL(`${AVATAR_PROXY_PATHS[input.kind]}/${token}`, appUrl).toString(),
    )
  }
  return urls
}

/** The on-view picture URL of each publish destination, by its id. */
export const buildDestinationAvatarUrls = (input: {
  publishDestinationIds: readonly string[]
  workspaceId: string
}): Promise<Map<string, string>> =>
  buildAvatarProxyUrls({
    kind: "destinationAvatar",
    refIds: input.publishDestinationIds,
    workspaceId: input.workspaceId,
  })

/** The on-view picture URL of each post creator row, by its id. */
export const buildPostAuthorAvatarUrls = (input: {
  channelPostAuthorIds: readonly string[]
  workspaceId: string
}): Promise<Map<string, string>> =>
  buildAvatarProxyUrls({
    kind: "postAuthorAvatar",
    refIds: input.channelPostAuthorIds,
    workspaceId: input.workspaceId,
  })

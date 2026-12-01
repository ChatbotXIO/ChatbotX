import {
  channelPostAuthorAvatarService,
  resolveTenantSettings,
} from "@chatbotx.io/business"
import { getPublicFileUrl } from "@chatbotx.io/business/utils"
import { createPostAuthorAvatarOps } from "@chatbotx.io/channel-registry/post-author-avatar-ops"
import { toLogSafeError } from "@chatbotx.io/logger"
import { type NextRequest, NextResponse } from "next/server"
import { httpLogger } from "@/lib/log"
import { placeholderUrl, resolveMediaRequest } from "../../media-proxy"

type RouteContext = { params: Promise<{ token: string }> }

/**
 * Picture of a post creator (`ChannelPostAuthor`), served like the publish
 * destination picture: the stored copy when there is one, otherwise a picture
 * URL resolved live (so the first view already shows it) while the `low` job
 * mirrors it. The inbox token is used server side only.
 */
export const GET = async (request: NextRequest, context: RouteContext) => {
  const { token } = await context.params
  const resolvedRequest = await resolveMediaRequest({
    kind: "postAuthorAvatar",
    request,
    token,
  })
  if (resolvedRequest instanceof NextResponse) {
    return resolvedRequest
  }
  const placeholder = () =>
    NextResponse.redirect(placeholderUrl(request, "default-avatar.svg"), 302)

  try {
    const view = await channelPostAuthorAvatarService.resolveForView(
      {
        channelPostAuthorId: resolvedRequest.refId,
        workspaceId: resolvedRequest.workspaceId,
      },
      createPostAuthorAvatarOps(),
    )
    if (!view) {
      return new NextResponse(null, { status: 404 })
    }
    if (view.kind === "placeholder") {
      return placeholder()
    }
    if (view.kind === "fresh") {
      return NextResponse.redirect(view.url, 302)
    }
    const { storageUrl } = await resolveTenantSettings({
      workspaceId: resolvedRequest.workspaceId,
    })
    return NextResponse.redirect(getPublicFileUrl(view.path, storageUrl), 302)
  } catch (err) {
    httpLogger.error(
      { channelPostAuthorId: resolvedRequest.refId, err: toLogSafeError(err) },
      "Failed to serve post author avatar; serving placeholder",
    )
    return placeholder()
  }
}

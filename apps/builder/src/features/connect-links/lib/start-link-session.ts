import "server-only"
import {
  connectionStateService,
  isWorkspaceScheduledForDeletion,
  workspaceService,
} from "@chatbotx.io/business"
import {
  connectLinkService,
  deriveConnectLinkStatus,
} from "@chatbotx.io/business/connect-link"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import {
  connectionNotConfiguredException,
  connectLinkUnavailableException,
} from "@chatbotx.io/business/errors"
import { connectionService } from "@chatbotx.io/connections"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import {
  resolveOAuthCredential,
  resolveReconnectOAuthCredential,
} from "@/features/connections/lib/resolve-connect-credential"
import { getOriginFromHeader } from "@/lib/domain"
import { sanitizeOptionalReturnUrl } from "@/lib/oauth-referer"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { checkWorkspaceOwnerAccess } from "@/lib/workspace/authorize-workspace-access"

const resolveLinkActor = (link: {
  issuerUserId: string | null
  issuerTokenId: string | null
}) => {
  if (link.issuerUserId) {
    return { actorUserId: link.issuerUserId }
  }
  if (link.issuerTokenId) {
    return { actorTokenId: link.issuerTokenId }
  }
  return
}

const CONTINUE_PATH = "/connect-link/continue"

const IN_FLIGHT = new Set(["pending", "authorized", "awaiting_selection"])

/**
 * The deliberate POST that turns a passive link into a short-lived
 * `ConnectSession`. Returns where to send the browser: the provider's
 * authorize URL, or the continue page when an authorization is already
 * under way in this link.
 *
 * Concurrency: the session is created first and then bound with a
 * compare-and-set on `ConnectLink.activeSessionId`; the loser of a race
 * cancels its own session, so the link is only ever bound to one session. A
 * loser's session exists briefly (until it is cancelled) before that.
 */
export const startConnectLinkSession = async (
  token: string,
  browserCookie?: string,
): Promise<{
  redirectTo: string
  cookie?: string
  /** Set on a newly started session: the action must put the secret in this browser's cookie. */
  browserBinding?: { session: ConnectSessionModel; secret: string | null }
}> => {
  const link = await connectLinkService.findByToken(token)
  if (!link) {
    throw connectLinkUnavailableException()
  }
  const status = deriveConnectLinkStatus(link)
  if (status !== "pending" && status !== "in_progress") {
    throw connectLinkUnavailableException()
  }
  // Attribution must survive: a link whose issuer was deleted is not usable.
  const actor = resolveLinkActor(link)
  if (!actor) {
    throw connectLinkUnavailableException()
  }

  if (link.activeSessionId) {
    const existing = await connectSessionService.findById(link.activeSessionId)
    if (existing && IN_FLIGHT.has(existing.status)) {
      // Another browser is mid-authorization on this link: a second visitor
      // (a forwarded or leaked link) must not adopt it.
      if (!(await connectLinkService.isActiveBrowser(link, browserCookie))) {
        throw connectLinkUnavailableException()
      }
      const action = existing.nextAction
      return {
        redirectTo:
          existing.status === "pending" && action?.type === "open_url"
            ? action.url
            : CONTINUE_PATH,
      }
    }
    await connectLinkService.releaseSession({
      id: link.id,
      sessionId: link.activeSessionId,
    })
  }

  const workspace = await workspaceService.findById({ id: link.workspaceId })
  if (isWorkspaceScheduledForDeletion(workspace)) {
    throw connectLinkUnavailableException()
  }
  if (await checkWorkspaceOwnerAccess({ ownerId: workspace.ownerId })) {
    throw connectLinkUnavailableException()
  }
  const ownerId = await resolveOwnerForWorkspace(workspace)
  const reconnectConnection =
    link.purpose === "reconnect" && link.reconnectConnectionId
      ? await connectionStateService.getForWorkspace({
          id: link.reconnectConnectionId,
          workspaceId: link.workspaceId,
        })
      : undefined
  const resolved = reconnectConnection
    ? await resolveReconnectOAuthCredential({
        connection: reconnectConnection,
        ownerId,
      })
    : await resolveOAuthCredential({ provider: link.provider, ownerId })
  if (!resolved) {
    throw connectionNotConfiguredException(link.provider)
  }
  await assertChannelCreatable(link.workspaceId, link.provider)

  const origin = await getOriginFromHeader()
  const allowedReturn = origin
    ? await sanitizeOptionalReturnUrl(new URL(CONTINUE_PATH, origin).toString())
    : undefined
  const sessionReturn = allowedReturn
    ? {
        returnUrl: CONTINUE_PATH,
        originHost: new URL(allowedReturn).host,
      }
    : { returnUrl: CONTINUE_PATH }

  const common = {
    workspaceId: link.workspaceId,
    credential: resolved.credential,
    callbackUrl: resolved.callbackUrl,
    platformOwnerId: ownerId,
    connectLinkId: link.id,
    // The visitor's own browser round trip: a copied provider URL must not finish it.
    bindToBrowser: true,
    ...sessionReturn,
    ...actor,
  }
  const { session, nextAction, browserBindingSecret } =
    link.purpose === "reconnect" && link.reconnectConnectionId
      ? await connectionService.reconnect({
          ...common,
          connectionId: link.reconnectConnectionId,
        })
      : await connectionService.startSession({
          ...common,
          provider: link.provider,
          purpose: "connect",
        })

  // Check before binding: binding first would lock the link to a session
  // whose browser never receives a cookie or a redirect.
  if (nextAction.type !== "open_url") {
    await connectSessionService.cancel({
      id: session.id,
      workspaceId: link.workspaceId,
    })
    throw connectLinkUnavailableException()
  }

  const browserNonce = connectLinkService.newBrowserNonce()
  const bound = await connectLinkService.bindSession({
    id: link.id,
    sessionId: session.id,
    browserNonce,
  })
  if (!bound) {
    await connectSessionService.cancel({
      id: session.id,
      workspaceId: link.workspaceId,
    })
    throw connectLinkUnavailableException()
  }
  return {
    redirectTo: nextAction.url,
    cookie: `${link.id}.${browserNonce}`,
    browserBinding: { session, secret: browserBindingSecret },
  }
}

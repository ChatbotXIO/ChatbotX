import "server-only"
import { connectionStateService } from "@chatbotx.io/business"
import {
  connectionNotConfiguredException,
  connectionNotOAuthException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import { CONNECTION_REGISTRY } from "@chatbotx.io/connections"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import { assertGenericProviderAllowed } from "@/features/connections/lib/assert-generic-provider-allowed"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { resolveOAuthCredential } from "@/features/connections/lib/resolve-connect-credential"

/**
 * Providers a login-free connect link never offers: Facebook Ads uses its own
 * Ads session (`features/ads-connect`), and LeadConnector is connected only from
 * the workspace's settings.
 */
const NOT_SESSION_OAUTH: ReadonlySet<IntegrationType> = new Set([
  "facebookAds",
  "leadConnector",
] satisfies IntegrationType[])

/** True when the provider connects through the shared `ConnectSession` OAuth path. */
export const isSessionOAuthProvider = (provider: IntegrationType): boolean => {
  const strategy = CONNECTION_REGISTRY[provider]?.provider.strategy
  return (
    !NOT_SESSION_OAUTH.has(provider) &&
    (strategy === "oauth_redirect" || strategy === "oauth_popup")
  )
}

/**
 * Everything a link needs verified at issuance: the provider is a session
 * OAuth provider, allowed on the generic path, visible to the tenant, and has
 * a configured platform credential; a reconnect target belongs to the
 * workspace and to the same provider.
 */
export const assertConnectLinkProvider = async (input: {
  workspaceId: string
  provider: IntegrationType
  ownerId: string
  reconnectConnectionId?: string
}): Promise<void> => {
  if (!isSessionOAuthProvider(input.provider)) {
    throw connectionNotOAuthException(input.provider)
  }
  assertGenericProviderAllowed(input.provider)
  await assertChannelCreatable(input.workspaceId, input.provider)
  const credential = await resolveOAuthCredential({
    provider: input.provider,
    ownerId: input.ownerId,
  })
  if (!credential) {
    throw connectionNotConfiguredException(input.provider)
  }
  if (input.reconnectConnectionId) {
    const target = await connectionStateService.getForWorkspace({
      id: input.reconnectConnectionId,
      workspaceId: input.workspaceId,
    })
    if (!target || target.provider !== input.provider) {
      throw notFoundException("Connection not found")
    }
  }
}

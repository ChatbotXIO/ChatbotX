import { platformCredentialService } from "@chatbotx.io/business"
import {
  type AdsConnectSession,
  adsConnectService,
} from "@chatbotx.io/business/ads-connect"
import { failSession } from "@chatbotx.io/connections"
import { appendConnectError } from "@chatbotx.io/utils/connection"
import { getCurrentUser } from "@/lib/auth/utils"
import { logger } from "@/lib/log"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"

/**
 * Completes the OAuth callback of an Ads `ConnectSession`
 * (`facebook_ads` / `messaging_ads`). Both reuse the Messenger Facebook app
 * credential and its callback, so the session's provider is `messenger`; the
 * business layer owns every check and transition. Returns the URL to
 * redirect to: `returnUrl`, with `?connect_error=` when the connect failed.
 */
export const completeAdsConnectCallback = async ({
  session,
  returnUrl,
  code,
  headers,
}: {
  session: AdsConnectSession
  returnUrl: string
  code: string
  headers: Headers
}): Promise<string> => {
  const credential = session.platformOwnerId
    ? await platformCredentialService.resolveForOwner({
        ownerId: session.platformOwnerId,
        type: "messenger",
      })
    : null
  if (!credential) {
    logger.error(
      { sessionId: session.id },
      "Ads connect session platform credential missing",
    )
    await failSession(session, "internal_error", ["pending"])
    return appendConnectError(returnUrl, "internal_error")
  }

  const failure = await adsConnectService.completeAdsAuthorization({
    session,
    user: await getCurrentUser(),
    code,
    credentialConfig: credential.config,
    // Must match the redirect_uri used at authorize time.
    callbackUrl: await buildProviderCallbackUrl(
      credential,
      "/integrations/messenger/callback",
    ),
    request: {
      ipAddress: getGuestClientIp(headers),
      userAgent: headers.get("user-agent") ?? undefined,
    },
  })
  return failure ? appendConnectError(returnUrl, failure) : returnUrl
}

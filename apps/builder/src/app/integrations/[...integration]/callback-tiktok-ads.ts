import { platformCredentialService } from "@chatbotx.io/business"
import {
  type AdsConnectSession,
  adsConnectService,
} from "@chatbotx.io/business/ads-connect"
import { failSession } from "@chatbotx.io/connections"
import { appendConnectError } from "@chatbotx.io/utils/connection"
import { getCurrentUser } from "@/lib/auth/utils"
import { logger } from "@/lib/log"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"

/**
 * Completes the OAuth callback of a `tiktok_ads` `ConnectSession`. TikTok
 * redirects with `auth_code` (also `code`) and the `state` we sent; there is no
 * `redirect_uri` to rebuild, because the exchange does not take one. Returns the
 * URL to redirect to: `returnUrl`, with `?connect_error=` when the connect failed.
 */
export const completeTiktokAdsConnectCallback = async ({
  session,
  returnUrl,
  authCode,
  headers,
}: {
  session: AdsConnectSession
  returnUrl: string
  authCode: string
  headers: Headers
}): Promise<string> => {
  const credential = session.platformOwnerId
    ? await platformCredentialService.resolveForOwner({
        ownerId: session.platformOwnerId,
        type: "tiktokAds",
      })
    : null
  if (!credential) {
    logger.error(
      { sessionId: session.id },
      "TikTok Ads connect session platform credential missing",
    )
    await failSession(session, "internal_error", ["pending"])
    return appendConnectError(returnUrl, "internal_error")
  }

  const failure = await adsConnectService.completeTiktokAdsAuthorization({
    session,
    user: await getCurrentUser(),
    authCode,
    credential: {
      appId: credential.config.appId,
      secret: credential.config.secret,
    },
    request: {
      ipAddress: getGuestClientIp(headers),
      userAgent: headers.get("user-agent") ?? undefined,
    },
  })
  return failure ? appendConnectError(returnUrl, failure) : returnUrl
}

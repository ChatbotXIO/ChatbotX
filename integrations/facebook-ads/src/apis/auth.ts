import { z } from "zod"
import {
  DEFAULT_API_VERSION,
  FACEBOOK_ADS_SCOPES,
  type FacebookAdsRevocablePermission,
} from "../constants"
import { rescue } from "../exception"
import { facebookAdsGraphClient } from "../lib/http-client"

const FACEBOOK_OAUTH_BASE = "https://www.facebook.com"

export function generateAdsAuthUrl({
  clientId,
  redirectUrl,
  state,
  // Defaults to the base Ads scope set so the existing `facebookAds` flow is
  // unchanged. The per-channel messaging-ads connect flow (CTM/CTID/CTWA)
  // passes the base scopes PLUS its channel-specific additions — v3
  // correction #1 (out/plan/ctwa-ctm-ctid-box-merge.md): this hook did not
  // exist before and every extra scope a channel box needs must go through
  // it, never a second hardcoded scope list.
  scopes = FACEBOOK_ADS_SCOPES,
}: {
  clientId: string
  redirectUrl: string
  /** The raw OAuth `state` (`<sessionId>.<nonce>` of a `ConnectSession`). */
  state: string
  scopes?: readonly string[]
}): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUrl,
    scope: scopes.join(","),
    response_type: "code",
    // Only re-asks permissions that are missing, so a reconnect never
    // silently keeps a previously declined one.
    auth_type: "rerequest",
    state,
  })
  return `${FACEBOOK_OAUTH_BASE}/${DEFAULT_API_VERSION}/dialog/oauth?${params.toString()}`
}

export function exchangeCodeForToken(
  settings: { clientId: string; clientSecret: string },
  code: string,
  redirectUrl: string,
): Promise<string> {
  const endpoint = `${DEFAULT_API_VERSION}/oauth/access_token`

  return rescue(endpoint, async () => {
    const res: { access_token: string } = await facebookAdsGraphClient.get(
      endpoint,
      {
        searchParams: {
          client_id: settings.clientId,
          client_secret: settings.clientSecret,
          redirect_uri: redirectUrl,
          code,
        },
      },
    )
    return res.access_token
  })
}

/**
 * Exchange a short-lived user token for a long-lived (~60 day) one.
 * `expiresIn` is Facebook's `expires_in` in seconds; it can be absent when
 * Facebook returns a token without a fixed expiry.
 */
export function exchangeLongLivedToken(
  settings: { clientId: string; clientSecret: string },
  shortLivedToken: string,
): Promise<{ accessToken: string; expiresIn?: number }> {
  const endpoint = `${DEFAULT_API_VERSION}/oauth/access_token`

  return rescue(endpoint, async () => {
    const res: { access_token: string; expires_in?: number } =
      await facebookAdsGraphClient.get(endpoint, {
        searchParams: {
          grant_type: "fb_exchange_token",
          client_id: settings.clientId,
          client_secret: settings.clientSecret,
          fb_exchange_token: shortLivedToken,
        },
      })
    return { accessToken: res.access_token, expiresIn: res.expires_in }
  })
}

/**
 * Revokes ONE permission the user granted this app
 * (`DELETE /me/permissions/{permission}`). Never the whole app grant: the
 * page and messaging scopes are shared with the Messenger, Instagram, Lead
 * Ads and WhatsApp connections of the same Facebook user.
 */
export function revokePermission(
  accessToken: string,
  permission: FacebookAdsRevocablePermission,
): Promise<void> {
  const endpoint = `${DEFAULT_API_VERSION}/me/permissions/${permission}`

  return rescue(endpoint, async () => {
    await facebookAdsGraphClient.delete(endpoint, {
      searchParams: { access_token: accessToken },
    })
  })
}

/** The app-scoped Facebook user id the token belongs to (`GET /me?fields=id`). */
export function getAppScopedUserId(accessToken: string): Promise<string> {
  const endpoint = `${DEFAULT_API_VERSION}/me`

  return rescue(endpoint, async () => {
    const res: { id: string } = await facebookAdsGraphClient.get(endpoint, {
      searchParams: { fields: "id", access_token: accessToken },
    })
    return res.id
  })
}

const permissionsResponseSchema = z.object({
  data: z.array(z.object({ permission: z.string(), status: z.string() })),
})

/** The permissions the user token has actually been granted (`GET /me/permissions`, status "granted"). */
export function listGrantedPermissions(accessToken: string): Promise<string[]> {
  const endpoint = `${DEFAULT_API_VERSION}/me/permissions`

  return rescue(endpoint, async () => {
    const res = permissionsResponseSchema.parse(
      await facebookAdsGraphClient.get(endpoint, {
        searchParams: { access_token: accessToken },
      }),
    )
    return res.data
      .filter((entry) => entry.status === "granted")
      .map((entry) => entry.permission)
  })
}

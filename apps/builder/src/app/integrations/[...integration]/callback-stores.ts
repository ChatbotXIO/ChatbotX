import {
  facebookMarketingMessagesService,
  integrationMetaCatalogService,
} from "@chatbotx.io/business"
import {
  exchangeCodeForToken as exchangeFacebookAdsCode,
  exchangeLongLivedToken as exchangeFacebookAdsLongLivedToken,
  type FacebookAdsAuthValue,
} from "@chatbotx.io/integration-facebook-ads"
import {
  type FacebookUser,
  getFacebookUser as getMessengerFacebookUser,
} from "@chatbotx.io/integration-messenger"
import type { MetaCatalogAuthValue } from "@chatbotx.io/integration-meta-catalog/schemas"
import { AuthType } from "@chatbotx.io/sdk"
import { logger } from "@/lib/log"

// Exchange the OAuth code for a long-lived token and store it (encrypted) as
// the workspace's Marketing Messages grant. Deliberately does NOT reuse
// the Ads connect (`adsConnectService`): that writes `IntegrationFacebookAds`, the
// workspace-wide Ads connection, whose token is granted with a different
// permission set and must not be overwritten by a Marketing Messages grant.
export const storeMarketingMessagesConnection = async (args: {
  credentialConfig: { clientId: string; clientSecret: string; version?: string }
  code: string
  callbackUrl: string
  workspaceId: string
}): Promise<void> => {
  const shortLivedToken = await exchangeFacebookAdsCode(
    args.credentialConfig,
    args.code,
    args.callbackUrl,
  )
  const { accessToken, expiresIn } = await exchangeFacebookAdsLongLivedToken(
    args.credentialConfig,
    shortLivedToken,
  )
  const tokenExpiresAt = expiresIn
    ? new Date(Date.now() + expiresIn * 1000)
    : null

  // Best-effort: the grant must succeed even when the identity lookup fails,
  // which is why `facebookUserId` is nullable on the row.
  const fbUser = await lookupFacebookUser(() =>
    getMessengerFacebookUser(accessToken, args.credentialConfig.version),
  )

  const auth: FacebookAdsAuthValue = {
    authType: AuthType.custom,
    accessToken,
    expiresAt: tokenExpiresAt?.toISOString(),
  }
  await facebookMarketingMessagesService.upsertAuth({
    workspaceId: args.workspaceId,
    auth,
    tokenExpiresAt,
    facebookUserId: fbUser?.id,
  })
}

export const storeMetaCatalogConnection = async (args: {
  credentialConfig: { clientId: string; clientSecret: string; version?: string }
  code: string
  callbackUrl: string
  workspaceId: string
}): Promise<void> => {
  const shortLivedToken = await exchangeFacebookAdsCode(
    args.credentialConfig,
    args.code,
    args.callbackUrl,
  )
  const { accessToken, expiresIn } = await exchangeFacebookAdsLongLivedToken(
    args.credentialConfig,
    shortLivedToken,
  )
  const tokenExpiresAt = expiresIn
    ? new Date(Date.now() + expiresIn * 1000)
    : null
  const auth: MetaCatalogAuthValue = {
    accessToken,
    expiresAt: tokenExpiresAt?.toISOString(),
    version: args.credentialConfig.version,
  }
  await integrationMetaCatalogService.upsert({
    workspaceId: args.workspaceId,
    auth,
    tokenExpiresAt,
  })
}

// Best-effort: the connect flow works without the user identity, so a failed
// lookup only leaves `userInfo` unset on the integration row.
const lookupFacebookUser = async (
  fetchUser: () => Promise<FacebookUser>,
): Promise<FacebookUser | undefined> => {
  try {
    return await fetchUser()
  } catch (error) {
    logger.info({ err: error }, "Failed to fetch Facebook user profile")
    return
  }
}

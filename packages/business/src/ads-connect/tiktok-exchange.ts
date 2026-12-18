import type { TiktokAdsAdvertiser } from "@chatbotx.io/database/schema"
import {
  exchangeAuthCode,
  listAdvertisers,
  type TiktokAdsAppCredential,
  type TiktokAdsAuthValue,
} from "@chatbotx.io/integration-tiktok-ads"
import { logger } from "../logger"

/** What a completed TikTok Ads authorization produced. */
export type TiktokAdsExchangedGrant = {
  auth: TiktokAdsAuthValue
  /** Numeric permission ids TikTok granted, stored as given. */
  scopes: number[]
  advertisers: TiktokAdsAdvertiser[]
}

/**
 * Exchanges the single-use `auth_code` for the long-term token, then lists the
 * advertisers. The advertiser list is best effort: the code is already consumed
 * and the token works, so a failed list falls back to the ids of the token
 * response (named by their id) instead of losing the connection.
 */
export const exchangeTiktokAdsGrant = async (
  app: TiktokAdsAppCredential,
  authCode: string,
): Promise<TiktokAdsExchangedGrant> => {
  const grant = await exchangeAuthCode(app, authCode)
  try {
    const advertisers = await listAdvertisers(app, grant.auth.accessToken)
    return { auth: grant.auth, scopes: grant.scopes, advertisers }
  } catch (err) {
    logger.warn(
      { err },
      "Could not list the TikTok advertisers of a grant; using the token response ids",
    )
    return {
      auth: grant.auth,
      scopes: grant.scopes,
      advertisers: grant.advertiserIds.map((advertiserId) => ({
        advertiserId,
        name: advertiserId,
      })),
    }
  }
}

import {
  exchangeCodeForToken,
  exchangeLongLivedToken,
  type FacebookAdsAuthValue,
  getAppScopedUserId,
} from "@chatbotx.io/integration-facebook-ads"
import { AuthType } from "@chatbotx.io/sdk"
import { logger } from "../logger"

/** The Meta app credential an Ads connect exchanges its code with. */
export type AdsCredentialConfig = Parameters<typeof exchangeCodeForToken>[0]

/**
 * The single-use authorization code was accepted (short-lived token issued)
 * but the long-lived exchange then failed. The code cannot be replayed, so the
 * caller must not retry this callback; `cause` is the underlying failure.
 */
export class AdsCodeConsumedError extends Error {
  constructor(cause: unknown) {
    super(
      "The authorization code was consumed before the token exchange finished",
      {
        cause,
      },
    )
    this.name = "AdsCodeConsumedError"
  }
}

/** Best-effort: a failed lookup must never fail the connect (the code is already consumed). */
const lookupFacebookUserId = async (
  accessToken: string,
): Promise<string | null> => {
  try {
    return await getAppScopedUserId(accessToken)
  } catch (err) {
    logger.info({ err }, "Could not resolve the Facebook user of an Ads grant")
    return null
  }
}

/** Exchanges an OAuth code for the long-lived Ads token a grant stores. */
export const exchangeAdsGrant = async (
  config: AdsCredentialConfig,
  code: string,
  callbackUrl: string,
): Promise<{
  auth: FacebookAdsAuthValue
  tokenExpiresAt: Date | null
  /** The token owner's Facebook user id; null when the lookup failed. */
  facebookUserId: string | null
}> => {
  const shortLivedToken = await exchangeCodeForToken(config, code, callbackUrl)
  let longLived: Awaited<ReturnType<typeof exchangeLongLivedToken>>
  try {
    longLived = await exchangeLongLivedToken(config, shortLivedToken)
  } catch (err) {
    throw new AdsCodeConsumedError(err)
  }
  const tokenExpiresAt = longLived.expiresIn
    ? new Date(Date.now() + longLived.expiresIn * 1000)
    : null
  const auth: FacebookAdsAuthValue = {
    authType: AuthType.custom,
    accessToken: longLived.accessToken,
    expiresAt: tokenExpiresAt?.toISOString(),
  }
  const facebookUserId = await lookupFacebookUserId(longLived.accessToken)
  return { auth, tokenExpiresAt, facebookUserId }
}

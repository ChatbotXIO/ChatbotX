import { z } from "zod"
import {
  accessTokenDataSchema,
  advertiserListDataSchema,
  type TiktokAdsAppCredential,
  type TiktokAdsTokenGrant,
} from "./schemas"
import { client, send, unwrap } from "./transport"

/** `POST /oauth2/access_token/`: exchanges the single-use `auth_code` for the long-term token. */
export const exchangeAuthCode = async (
  app: TiktokAdsAppCredential,
  authCode: string,
): Promise<TiktokAdsTokenGrant> => {
  const endpoint = "oauth2/access_token"
  const body = await send(endpoint, () =>
    client
      .post("oauth2/access_token/", {
        json: {
          app_id: app.appId,
          secret: app.secret,
          auth_code: authCode,
        },
      })
      .json(),
  )
  const data = unwrap(endpoint, body, accessTokenDataSchema)
  return {
    auth: { accessToken: data.access_token },
    scopes: data.scope ?? [],
    advertiserIds: data.advertiser_ids ?? [],
  }
}

/** `GET /oauth2/advertiser/get/`: the advertiser accounts the token can use. */
export const listAdvertisers = async (
  app: TiktokAdsAppCredential,
  accessToken: string,
): Promise<{ advertiserId: string; name: string }[]> => {
  const endpoint = "oauth2/advertiser/get"
  const body = await send(endpoint, () =>
    client
      .get("oauth2/advertiser/get/", {
        headers: { "Access-Token": accessToken },
        searchParams: { app_id: app.appId, secret: app.secret },
      })
      .json(),
  )
  return unwrap(endpoint, body, advertiserListDataSchema).list.map((entry) => ({
    advertiserId: entry.advertiser_id,
    name: entry.advertiser_name ?? entry.advertiser_id,
  }))
}

/** `POST /oauth2/revoke_token/`: the token stops working. The caller decides whether a failure matters. */
export const revokeAccessToken = async (
  app: TiktokAdsAppCredential,
  accessToken: string,
): Promise<void> => {
  const endpoint = "oauth2/revoke_token"
  const body = await send(endpoint, () =>
    client
      .post("oauth2/revoke_token/", {
        headers: { "Access-Token": accessToken },
        json: {
          app_id: app.appId,
          secret: app.secret,
          access_token: accessToken,
        },
      })
      .json(),
  )
  unwrap(endpoint, body, z.unknown())
}

/**
 * The advertiser authorization URL copied from the TikTok app page, with the
 * `state` query param set or replaced (TikTok returns it on the redirect).
 */
export const buildAuthorizationUrl = (
  authorizationUrl: string,
  state: string,
): string => {
  const url = new URL(authorizationUrl)
  url.searchParams.set("state", state)
  return url.toString()
}

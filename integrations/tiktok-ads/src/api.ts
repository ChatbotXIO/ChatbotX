import ky from "ky"
import { z } from "zod"
import { TIKTOK_ADS_API_BASE, TIKTOK_ADS_REQUEST_TIMEOUT_MS } from "./constants"
import { TiktokAdsException, toTiktokAdsTransportError } from "./exception"
import {
  accessTokenDataSchema,
  advertiserListDataSchema,
  type TiktokAdsAppCredential,
  type TiktokAdsTokenGrant,
  tiktokAdsEnvelopeSchema,
} from "./schemas"

const SUCCESS_CODE = 0
/** `TiktokAdsException.code` of an answer that is not the documented envelope. */
const UNEXPECTED_BODY_CODE = -1

const client = ky.create({
  prefix: TIKTOK_ADS_API_BASE,
  timeout: TIKTOK_ADS_REQUEST_TIMEOUT_MS,
  // The auth code is single use: a retried POST could only fail.
  retry: 0,
})

/**
 * Sends one request and returns its parsed body. `advertiser/get` carries the
 * app secret in its query (TikTok requires it), so a ky error (its message and
 * `request.url`) must never leave this function: any failure becomes a
 * sanitized `TiktokAdsTransportError` that names only the endpoint and status.
 */
const send = async (
  endpoint: string,
  request: () => Promise<unknown>,
): Promise<unknown> => {
  try {
    return await request()
  } catch (error) {
    throw toTiktokAdsTransportError(endpoint, error)
  }
}

/** Parses an answer and applies the `code` rule: non-zero is a failure even on HTTP 200. */
const unwrap = <T extends z.ZodType>(
  endpoint: string,
  body: unknown,
  dataSchema: T,
): z.infer<T> => {
  const envelope = tiktokAdsEnvelopeSchema.safeParse(body)
  if (!envelope.success) {
    throw new TiktokAdsException(
      `TikTok Ads ${endpoint} answered an unexpected body`,
      UNEXPECTED_BODY_CODE,
    )
  }
  const { code, message, request_id, data } = envelope.data
  if (code !== SUCCESS_CODE) {
    throw new TiktokAdsException(
      message ?? `TikTok Ads ${endpoint} failed`,
      code,
      request_id,
    )
  }
  const parsed = dataSchema.safeParse(data)
  if (!parsed.success) {
    throw new TiktokAdsException(
      `TikTok Ads ${endpoint} answered an unexpected body`,
      UNEXPECTED_BODY_CODE,
      request_id,
    )
  }
  return parsed.data
}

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

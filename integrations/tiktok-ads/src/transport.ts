import ky from "ky"
import type { z } from "zod"
import { TIKTOK_ADS_API_BASE, TIKTOK_ADS_REQUEST_TIMEOUT_MS } from "./constants"
import { TiktokAdsException, toTiktokAdsTransportError } from "./exception"
import { tiktokAdsEnvelopeSchema } from "./schemas"

const SUCCESS_CODE = 0
/** `TiktokAdsException.code` of an answer that is not the documented envelope. */
const UNEXPECTED_BODY_CODE = -1

export const client = ky.create({
  prefix: TIKTOK_ADS_API_BASE,
  timeout: TIKTOK_ADS_REQUEST_TIMEOUT_MS,
  // The auth code is single use: a retried POST could only fail. Report reads
  // are retried by their caller, which counts every request against the quota.
  retry: 0,
})

/**
 * Sends one request and returns its result. `advertiser/get` carries the app
 * secret in its query (TikTok requires it), so a ky error (its message and
 * `request.url`) must never leave this function: any failure becomes a
 * sanitized `TiktokAdsTransportError` that names only the endpoint and status.
 */
export const send = async <T>(
  endpoint: string,
  request: () => Promise<T>,
): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    throw toTiktokAdsTransportError(endpoint, error)
  }
}

/** Parses an answer and applies the `code` rule: non-zero is a failure even on HTTP 200. */
export const unwrap = <T extends z.ZodType>(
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

/**
 * The response header TikTok sets when a synchronous report only covered the
 * newest 20,000 ads of the advertiser (Run a synchronous report, Response
 * Header `X-Tt-Ads-Throttle`, and Reporting FAQ "What's the 20,000-truncation
 * issue":
 * https://business-api.tiktok.com/portal/docs/run-a-synchronous-report/v1.3,
 * https://business-api.tiktok.com/portal/docs/reporting-faqs/v1.3).
 * Docs only, not checked on a real account.
 */
export const TIKTOK_ADS_THROTTLE_HEADER = "x-tt-ads-throttle"

/**
 * A GET with the advertiser's `Access-Token` header (Authentication v1.3).
 * Array and object query values are sent as JSON text, as every v1.3 example
 * does (`dimensions=["campaign_id"]`, `filtering={...}`). The token travels in
 * a header, never in the URL, so a sanitized error cannot carry it.
 */
export async function getJson<T extends z.ZodType>(input: {
  endpoint: string
  accessToken: string
  query: Record<string, string | number | boolean | object>
  dataSchema: T
}): Promise<{ data: z.infer<T>; throttle: string | null }> {
  const searchParams = Object.fromEntries(
    Object.entries(input.query).map(([key, value]) => [
      key,
      typeof value === "object" ? JSON.stringify(value) : String(value),
    ]),
  )
  const { body, throttle } = await send(input.endpoint, async () => {
    const response = await client.get(`${input.endpoint}/`, {
      headers: { "Access-Token": input.accessToken },
      searchParams,
    })
    return {
      throttle: response.headers.get(TIKTOK_ADS_THROTTLE_HEADER),
      body: (await response.json()) as unknown,
    }
  })
  return {
    data: unwrap(input.endpoint, body, input.dataSchema),
    throttle: throttle || null,
  }
}

/**
 * A POST with the advertiser's `Access-Token` header and a JSON body (every
 * v1.3 write: Content-Type `application/json`). Never retried here or by `ky`
 * (`retry: 0` on the client): a write that may have been applied must not be
 * sent twice. Failures are sanitized like every other request.
 */
export async function postJson<T extends z.ZodType>(input: {
  endpoint: string
  accessToken: string
  body: Record<string, unknown>
  dataSchema: T
}): Promise<{ data: z.infer<T> }> {
  const body = await send(
    input.endpoint,
    async () =>
      (await client
        .post(`${input.endpoint}/`, {
          headers: { "Access-Token": input.accessToken },
          json: input.body,
        })
        .json()) as unknown,
  )
  return { data: unwrap(input.endpoint, body, input.dataSchema) }
}

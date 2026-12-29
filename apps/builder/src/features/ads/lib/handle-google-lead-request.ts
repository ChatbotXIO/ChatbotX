import { storeGoogleLead } from "@chatbotx.io/business/ads-lead/google-intake"
import { parseGoogleLeadBody } from "@chatbotx.io/business/ads-lead/google-lead-payload"
import { endpointKeyMatches } from "@chatbotx.io/business/ads-lead/webhook-endpoint-key"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { toLoggableDatabaseError } from "@chatbotx.io/database/client"
import { adsLeadWebhookEndpointRepository } from "@chatbotx.io/database/repositories/ads-lead/webhook-endpoint"
import { readBodyWithLimit } from "@/features/inbound-webhooks/lib/handle-inbound-request"
import { logger } from "@/lib/log"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import {
  getGuestClientIp,
  UNKNOWN_CLIENT_IP,
} from "@/lib/rate-limit/guest-rate-limit"

/** The unguessable id in the address: 32 random bytes in base64url. */
const PUBLIC_ID_SHAPE = /^[A-Za-z0-9_-]{32,64}$/
/** A lead form has a few dozen answers; this is far above that and far below a flood. */
const MAX_BODY_BYTES = 256 * 1024

/** Per 10-second window, see `checkApiRateLimit`. */
const PREAUTH_LIMIT_PER_IP = 300
// Callers behind a proxy that sets no client-IP header share one bucket: it needs head-room, but
// it must exist, or a flood of unknown ids would be unbounded.
const PREAUTH_LIMIT_UNKNOWN_IP = 1500
/** Refused deliveries (unreadable, not a lead, wrong key) per address. */
const REJECTED_LIMIT_PER_ENDPOINT = 30
/** Accepted deliveries per address: far above any lead form, answered with a retryable 503. */
const ACCEPTED_LIMIT_PER_ENDPOINT = 600

/** Google reads `{}` as stored; an error carries only a fixed message (never any of the input). */
const reply = (
  status: number,
  message?: string,
  headers?: Record<string, string>,
) =>
  new Response(JSON.stringify(message ? { message } : {}), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  })

const retryAfterHeader = (retryAfter: number) => ({
  "Retry-After": String(retryAfter),
})

/**
 * One Google lead form delivery. The address resolves the workspace and the account; the key in
 * the body only proves the sender. 200 `{}` = stored (or a repeat); 4xx = refused, Google does not
 * retry (the lead stays in Google Ads for 30 days); 5xx = not stored, Google delivers again.
 * Nothing of the body is logged or echoed.
 */
export const handleGoogleLeadRequest = async (input: {
  publicId: string
  request: Request
}): Promise<Response> => {
  const { publicId, request } = input
  if (!PUBLIC_ID_SHAPE.test(publicId)) {
    return reply(404, "Not found")
  }
  const clientIp = getGuestClientIp(request.headers)
  const preauth = await checkApiRateLimit({
    scope: "ads-lead-endpoint-preauth-rate-limit",
    key: clientIp,
    limit:
      clientIp === UNKNOWN_CLIENT_IP
        ? PREAUTH_LIMIT_UNKNOWN_IP
        : PREAUTH_LIMIT_PER_IP,
  })
  if (preauth.limited) {
    // Google may share an address with many senders, and a 429 is not retried: a retryable 503.
    return reply(503, "Busy, try again", retryAfterHeader(preauth.retryAfter))
  }
  const text = await readBodyWithLimit(request, MAX_BODY_BYTES)
  if (text === null) {
    return reply(413, "The request body is too large")
  }
  const endpoint =
    await adsLeadWebhookEndpointRepository.findByPublicId(publicId)
  if (!endpoint) {
    return reply(404, "Not found")
  }

  const payload = parseGoogleLeadBody(text)
  const isAuthentic =
    payload !== null && (await endpointKeyMatches(endpoint, payload.google_key))
  if (!(payload && isAuthentic)) {
    const rejected = await checkApiRateLimit({
      scope: "ads-lead-endpoint-rejected-rate-limit",
      key: endpoint.id,
      limit: REJECTED_LIMIT_PER_ENDPOINT,
    })
    if (rejected.limited) {
      return reply(
        429,
        "Too many requests",
        retryAfterHeader(rejected.retryAfter),
      )
    }
    return payload
      ? reply(403, "The key does not match")
      : reply(400, "The body is not a lead form delivery")
  }

  const accepted = await checkApiRateLimit({
    scope: "ads-lead-endpoint-rate-limit",
    key: endpoint.id,
    limit: ACCEPTED_LIMIT_PER_ENDPOINT,
  })
  if (accepted.limited) {
    // An authenticated sender is told to come back (5xx): a 429 is not retried by Google.
    return reply(503, "Busy, try again", retryAfterHeader(accepted.retryAfter))
  }
  try {
    await storeGoogleLead({ endpoint, payload })
  } catch (err) {
    if (err instanceof ChatbotXException && err.httpStatusCode === 404) {
      return reply(404, "Not found")
    }
    logger.error(
      {
        err: toLoggableDatabaseError(err),
        endpointId: endpoint.id,
      },
      "Google lead form delivery was not stored",
    )
    return reply(503, "Could not store the lead, try again")
  }
  return reply(200)
}

import { createHmac, timingSafeEqual } from "node:crypto"

export function isValidTwilioSignature(p: {
  authToken: string
  url: string
  params: Record<string, string>
  signature: string | null
}): boolean {
  if (!(p.signature && p.authToken)) {
    return false
  }
  const data = Object.keys(p.params)
    .sort()
    .reduce((acc, k) => acc + k + p.params[k], p.url)
  const expected = createHmac("sha1", p.authToken).update(data).digest("base64")
  const a = Buffer.from(expected)
  const b = Buffer.from(p.signature)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * A webhook signature check that accepts the URL Twilio was given (built from
 * the stored webhook base) or the URL this request actually reached (behind a
 * proxy: x-forwarded-*), whichever Twilio signed.
 */
export function twilioSignatureVerifier(p: {
  authToken: string
  signature: string | null
  requestUrl: string
}): (url: string, params: Record<string, string>) => boolean {
  const { authToken, signature, requestUrl } = p
  return (url, params) =>
    isValidTwilioSignature({ authToken, url, params, signature }) ||
    (requestUrl !== url &&
      isValidTwilioSignature({ authToken, url: requestUrl, params, signature }))
}

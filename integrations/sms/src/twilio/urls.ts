const TRAILING_SLASHES = /\/+$/

export const smsTwilioActions = ["inbound", "status"] as const

export type SmsTwilioAction = (typeof smsTwilioActions)[number]

export const isSmsTwilioAction = (value: string): value is SmsTwilioAction =>
  (smsTwilioActions as readonly string[]).includes(value)

/**
 * The one place an SMS Twilio callback URL is built, so the URL registered on
 * the Messaging Service and the one the route verifies the signature over
 * always agree.
 */
export function smsTwilioUrl(
  baseUrl: string,
  serviceRowId: string,
  action: SmsTwilioAction,
): string {
  return `${baseUrl.replace(TRAILING_SLASHES, "")}/integrations/sms/twilio/${serviceRowId}/${action}`
}

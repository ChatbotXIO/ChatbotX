const TRAILING_SLASHES = /\/+$/

export const voiceTwilioActions = [
  "voice",
  "gather",
  "next",
  "silence",
  "status",
] as const

export type VoiceTwilioAction = (typeof voiceTwilioActions)[number]

export const isVoiceTwilioAction = (
  value: string,
): value is VoiceTwilioAction =>
  (voiceTwilioActions as readonly string[]).includes(value)

/** The prefix every voice callback URL of one base shares. */
export const voiceTwilioUrlPrefix = (baseUrl: string): string =>
  `${baseUrl.replace(TRAILING_SLASHES, "")}/integrations/voice/twilio/`

/**
 * The one place a Twilio callback URL is built, so the TwiML the integration
 * returns and the builder route that receives the callback always agree.
 */
export function voiceTwilioUrl(
  baseUrl: string,
  inboxId: string,
  action: VoiceTwilioAction,
): string {
  return `${voiceTwilioUrlPrefix(baseUrl)}${inboxId}/${action}`
}

/**
 * The base every Twilio URL of one integration row is built from: the origin
 * stored at connect (`auth.webhookBaseUrl`), else the caller's fallback.
 */
export function voiceWebhookBaseUrl(
  auth: { webhookBaseUrl?: unknown } | null | undefined,
  fallback: string,
): string {
  const stored = auth?.webhookBaseUrl
  return typeof stored === "string" && stored.length > 0 ? stored : fallback
}

import type { BaseConfig, CustomAuthValue } from "@chatbotx.io/sdk"
import { z } from "zod"

export const voiceProviderSchema = z.enum(["twilio", "audiocodes"])

/** `IntegrationVoice.auth` for a Twilio number; the Auth Token stays encrypted at rest. */
export const twilioVoiceAuthSchema = z
  .object({
    authType: z.literal("custom"),
    provider: z.literal("twilio"),
    accountSid: z.string().min(1),
    authTokenEncrypted: z.string().min(1),
    /** Origin Twilio was configured with at connect; every callback URL uses it. */
    webhookBaseUrl: z.string().url().optional(),
  })
  .passthrough()

export type VoiceAuthValue = CustomAuthValue & {
  provider?: z.infer<typeof voiceProviderSchema>
  accountSid?: string
  authTokenEncrypted?: string
  /**
   * The origin the number's Twilio webhooks were configured with at connect.
   * Every Twilio callback URL (TwiML redirects, signature validation) is built
   * from it so all requests for one number reach one host.
   */
  webhookBaseUrl?: string
}

export type VoiceConfig = BaseConfig

export type VoiceActions = Record<string, never>

/**
 * Inbound job payload, enqueued by the provider webhook (Twilio) and parsed by
 * `receiveMessage`. `at` (ms) is the time the provider event was received; it
 * keys the stored message so a retried job does not duplicate it.
 */
const base = {
  provider: voiceProviderSchema,
  callId: z.string().min(1),
  from: z.string().nullable(),
  at: z.number().optional(),
}

export const voiceInboundPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("callStarted"), ...base, to: z.string() }),
  z.object({
    kind: z.literal("speech"),
    ...base,
    text: z.string(),
    confidence: z.number(),
  }),
  z.object({
    kind: z.literal("digits"),
    ...base,
    digits: z.string(),
    quickReplyPostback: z.string().nullable(),
  }),
])

export type VoiceInboundPayload = z.infer<typeof voiceInboundPayloadSchema>

const E164 = /^\+[1-9]\d{1,14}$/
const LEADING_PLUS = /^\+/

/**
 * Digits Twilio puts in `From` when the carrier passes a withheld caller id
 * as a word (help.twilio.com/articles/223179988): they look like E.164 once a
 * `+` is added, so every withheld caller would otherwise share one contact.
 * The table is Twilio's published one; confirm the exact `From` formatting
 * (with/without `+`) in the manual E2E.
 */
export const TWILIO_WITHHELD_CALLER_ID_DIGITS: ReadonlySet<string> = new Set([
  "266696687", // ANONYMOUS
  "7378742833", // RESTRICTED
  "2562533", // BLOCKED
  "8656696", // UNKNOWN
  "86282452253", // UNAVAILABLE
  "464", // EMPTY / no caller id
])

/**
 * True when `from` is a real caller's E.164 number: not withheld, not a word
 * such as "Anonymous", and not one of Twilio's withheld-caller sentinels.
 */
export const isDialableCallerId = (
  from: string | null | undefined,
): from is string =>
  typeof from === "string" &&
  E164.test(from) &&
  !TWILIO_WITHHELD_CALLER_ID_DIGITS.has(from.replace(LEADING_PLUS, ""))

/** The message source id of a call's "Incoming call" row (one per call). */
export const voiceCallStartSourceId = (callId: string): string =>
  `${callId}:start`

/**
 * The contactInbox source id of a caller: the E.164 number, or a per-call id
 * for withheld caller ids so concurrent anonymous calls never share a contact.
 */
export function voiceContactSourceId(p: {
  from: string | null
  callId: string
}): string {
  return isDialableCallerId(p.from) ? p.from : `anonymous:${p.callId}`
}

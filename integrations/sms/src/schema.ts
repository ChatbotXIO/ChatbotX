import type { BaseConfig, CustomAuthValue } from "@chatbotx.io/sdk"
import { z } from "zod"

/**
 * The merged auth the channel registry hands to every SMS handler: the
 * service row's secret (`accountSid`, `authTokenEncrypted`) plus the inbox's
 * own number. The Auth Token stays encrypted at rest.
 */
export type SmsAuthValue = CustomAuthValue & {
  provider: "twilio"
  accountSid: string
  authTokenEncrypted: string
  serviceId: string
  messagingServiceSid: string
  phoneNumber: string
  providerNumberId: string
}

export type SmsConfig = BaseConfig

export type SmsActions = Record<string, never>

/** Parsed Twilio inbound webhook (the route handler maps the form post to this). */
export const smsInboundPayloadSchema = z.object({
  messageSid: z.string(),
  from: z.string(),
  to: z.string(),
  body: z.string(),
  media: z.array(z.object({ url: z.string().url(), contentType: z.string() })),
  optOutType: z.string().nullable(),
})

export type SmsInboundPayload = z.infer<typeof smsInboundPayloadSchema>

/**
 * Status job payload, the shape `apps/worker/.../message-status.ts` reads:
 * `messageId` (found by source id), `status`, `error` (stored as the event's
 * error data) and `timestamp` (epoch seconds or milliseconds: the worker runs
 * it through `normalizeEpochTimestamp`, which ignores date strings). Only
 * terminal states are enqueued.
 */
export const smsStatusPayloadSchema = z.object({
  messageId: z.string(),
  to: z.string(),
  status: z.enum(["delivered", "failed"]),
  timestamp: z.number().nullable().optional(),
  error: z.object({ code: z.number(), message: z.string() }).nullable(),
})

export type SmsStatusPayload = z.infer<typeof smsStatusPayloadSchema>

/**
 * What workspace teardown passes to `disconnect`: the service row's auth plus
 * the number's pool pair (`inboxToAuth` in the workspace lifecycle service).
 */
export type SmsDisconnectAuth = SmsAuthValue & {
  smsNumber?: { messagingServiceSid: string; providerNumberId: string }
}

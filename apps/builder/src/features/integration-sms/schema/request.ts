import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/** Max numbers one connect call takes (each is its own transaction and Twilio update). */
export const MAX_SMS_NUMBERS_PER_CONNECT = 50

/** Twilio credentials. Sent only in request bodies; stored encrypted, never logged or returned. */
export const smsTwilioCredentialsRequest = z.object({
  accountSid: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Twilio Account SID (starts with `AC`). Find it on the Twilio Console home page.",
    ),
  authToken: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Twilio Auth Token of the same account (Twilio Console home page). Stored encrypted; it is never returned by the API.",
    ),
})

export type SmsTwilioCredentialsRequest = z.infer<
  typeof smsTwilioCredentialsRequest
>

export const connectTwilioSmsRequest = smsTwilioCredentialsRequest.extend({
  numberSids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MAX_SMS_NUMBERS_PER_CONNECT)
    .describe(
      "Sids (`PN…`) of the Twilio phone numbers to connect, each as its own SMS inbox. Get them from `smsChannels.listTwilioNumbers`; only SMS-capable numbers connect.",
    ),
})

export type ConnectTwilioSmsRequest = z.infer<typeof connectTwilioSmsRequest>

/** Session (UI) listing: the credentials plus the workspace the numbers are checked against. */
export const listTwilioSmsNumbersInternalRequest =
  smsTwilioCredentialsRequest.extend({ workspaceId: zodBigintAsString() })

export const smsChannelIdRequest = z.object({
  id: zodBigintAsString().describe(
    "SMS channel (integration) id. Get it from `smsChannels.list`.",
  ),
})

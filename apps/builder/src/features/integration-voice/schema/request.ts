import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/** Max numbers one connect call takes (each is its own transaction and Twilio update). */
export const MAX_TWILIO_NUMBERS_PER_CONNECT = 50

/** Twilio credentials. Sent only in request bodies; never stored in plain text, logged or returned. */
export const twilioCredentialsRequest = z.object({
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

export type TwilioCredentialsRequest = z.infer<typeof twilioCredentialsRequest>

export const connectTwilioRequest = twilioCredentialsRequest.extend({
  numberSids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MAX_TWILIO_NUMBERS_PER_CONNECT)
    .describe(
      "Sids (`PN…`) of the Twilio phone numbers to connect, each as its own Voice inbox. Get them from `voiceChannels.listTwilioNumbers`; only voice-capable numbers connect.",
    ),
})

export type ConnectTwilioRequest = z.infer<typeof connectTwilioRequest>

/** Session (UI) listing: the credentials plus the workspace the numbers are checked against. */
export const listTwilioNumbersInternalRequest = twilioCredentialsRequest.extend(
  { workspaceId: zodBigintAsString() },
)

export const voiceChannelIdRequest = z.object({
  id: zodBigintAsString().describe(
    "Voice channel (integration) id. Get it from `voiceChannels.list`.",
  ),
})

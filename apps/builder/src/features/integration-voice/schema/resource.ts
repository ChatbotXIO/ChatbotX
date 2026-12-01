import { z } from "zod"

export const twilioNumberResource = z.object({
  sid: z.string().describe("Twilio phone number sid (`PN…`)."),
  phoneNumber: z.string().describe("E.164 phone number."),
  friendlyName: z.string().describe("Twilio friendly name."),
  voiceCapable: z
    .boolean()
    .describe("Whether the number can take calls; only these can connect."),
  voiceUrl: z.string().nullable().describe("The number's current Voice URL."),
  voiceMethod: z.string().nullable(),
  statusCallback: z.string().nullable(),
  statusCallbackMethod: z.string().nullable(),
  voiceApplicationSid: z
    .string()
    .nullable()
    .describe("TwiML App the number currently uses, if any."),
  trunkSid: z
    .string()
    .nullable()
    .describe("SIP trunk the number currently uses, if any."),
  connectedInboxId: z
    .string()
    .nullable()
    .describe(
      "Inbox id when the number is already connected in this workspace; null otherwise.",
    ),
  inUseBy: z
    .string()
    .nullable()
    .describe(
      "What handles the number's calls today (Voice URL, TwiML App or SIP trunk); null when nothing does. Connecting replaces it, disconnecting restores it.",
    ),
})

export type TwilioNumberResource = z.infer<typeof twilioNumberResource>

export const twilioNumberConnectResultResource = z.object({
  numberSid: z.string().describe("The requested Twilio number sid."),
  phoneNumber: z
    .string()
    .nullable()
    .describe("E.164 number; null when the sid was not found on the account."),
  status: z
    .enum(["connected", "duplicated", "failed"])
    .describe(
      "`connected`: a Voice inbox was created and Twilio now sends the number's calls here. `duplicated`: the number is already connected (in this or another workspace). `failed`: see `reason`.",
    ),
  inboxId: z
    .string()
    .nullable()
    .describe("Inbox of the connected number. See `inboxes.list`."),
  reason: z
    .enum([
      "notFound",
      "notVoiceCapable",
      "trunkAttached",
      "duplicated",
      "unknown",
    ])
    .nullable()
    .describe(
      "Why the number was not connected; null when connected. `notFound`: the sid is not on this Twilio account. `notVoiceCapable`: the number cannot take calls. `trunkAttached`: a SIP trunk routes the number — detach it from the trunk in Twilio first. `duplicated`: already connected (in this or another workspace). `unknown`: an unexpected error; try again.",
    ),
})

export type TwilioNumberConnectResult = z.infer<
  typeof twilioNumberConnectResultResource
>

/** Never includes `auth` or the Twilio Auth Token. */
export const voiceChannelResource = z.object({
  id: z.string().describe("Voice channel (integration) id."),
  inboxId: z.string().describe("Inbox this number feeds. See `inboxes.list`."),
  name: z.string().describe("Channel name (the Twilio friendly name)."),
  provider: z.string().describe("Voice provider, e.g. `twilio`."),
  phoneNumber: z.string().describe("E.164 phone number."),
  providerNumberId: z
    .string()
    .nullable()
    .describe("Provider id of the number (Twilio `PN…` sid)."),
  createdAt: z.date(),
})

export type VoiceChannelResource = z.infer<typeof voiceChannelResource>

export const audiocodesNumberConnectResultResource = z.object({
  phoneNumber: z.string().describe("The requested E.164 number."),
  status: z
    .enum(["connected", "duplicated", "failed"])
    .describe(
      "`connected`: a Voice inbox exists for the number (a repeat connect of a number already held here is `connected` too). `duplicated`: the number is connected in another workspace or as another provider. `failed`: see `reason`.",
    ),
  inboxId: z
    .string()
    .nullable()
    .describe("Inbox of the connected number. See `inboxes.list`."),
  reason: z
    .enum(["duplicated", "unknown"])
    .nullable()
    .describe(
      "Why the number was not connected; null when connected. `unknown`: an unexpected error; try again.",
    ),
})

export type AudioCodesNumberConnectResult = z.infer<
  typeof audiocodesNumberConnectResultResource
>

export const audiocodesEndpointResource = z.object({
  botUrl: z
    .string()
    .describe(
      "The Bot API URL to set as the bot's URL in the LiveHub AI Agents bot configuration.",
    ),
  tokenPrefix: z
    .string()
    .describe(
      "First characters of the token, to tell which token LiveHub holds.",
    ),
  token: z
    .string()
    .nullable()
    .describe(
      "The bearer token LiveHub sends to the Bot API; shown once; store it in LiveHub. Set only on the call that minted or regenerated it; null otherwise (it cannot be read back).",
    ),
})

export type AudioCodesEndpointResource = z.infer<
  typeof audiocodesEndpointResource
>

import { z } from "zod"

export const twilioSmsNumberResource = z.object({
  sid: z.string().describe("Twilio phone number sid (`PN…`)."),
  phoneNumber: z.string().describe("E.164 phone number."),
  friendlyName: z.string().describe("Twilio friendly name."),
  smsCapable: z
    .boolean()
    .describe(
      "Whether the number can send and receive SMS; only these can connect.",
    ),
  mmsCapable: z
    .boolean()
    .describe("Whether the number can send and receive MMS."),
  connectedInboxId: z
    .string()
    .nullable()
    .describe(
      "Inbox id when the number is already connected as an SMS channel in this workspace; null otherwise.",
    ),
  inUseBy: z
    .string()
    .nullable()
    .describe(
      "What handles the number's inbound SMS today (its own SMS URL or a TwiML App); null when nothing does. Connecting adds the number to a Messaging Service and never edits the number's own settings.",
    ),
})

export type TwilioSmsNumberResource = z.infer<typeof twilioSmsNumberResource>

export const smsNumberConnectResultResource = z.object({
  numberSid: z.string().describe("The requested Twilio number sid."),
  phoneNumber: z
    .string()
    .nullable()
    .describe("E.164 number; null when the sid was not found on the account."),
  status: z
    .enum(["connected", "duplicated", "failed"])
    .describe(
      "`connected`: an SMS inbox exists for the number. `duplicated`: the number is already connected (in this or another workspace). `failed`: see `reason`.",
    ),
  inboxId: z
    .string()
    .nullable()
    .describe("Inbox of the connected number. See `inboxes.list`."),
  reason: z
    .enum([
      "notFound",
      "notSmsCapable",
      "inOtherService",
      "duplicated",
      "unknown",
    ])
    .nullable()
    .describe(
      "Why the number was not connected; null when connected. `notFound`: the sid is not on this Twilio account. `notSmsCapable`: the number cannot send SMS. `inOtherService`: the number already belongs to another Twilio Messaging Service; remove it there first. `duplicated`: already connected (in this or another workspace). `unknown`: an unexpected error; try again.",
    ),
})

export type SmsNumberConnectResultResource = z.infer<
  typeof smsNumberConnectResultResource
>

/** Never includes `auth` or the Twilio Auth Token. */
export const smsChannelResource = z.object({
  id: z.string().describe("SMS channel (integration) id."),
  inboxId: z.string().describe("Inbox this number feeds. See `inboxes.list`."),
  name: z.string().describe("Channel name (the Twilio friendly name)."),
  phoneNumber: z.string().describe("E.164 phone number."),
  providerNumberId: z
    .string()
    .nullable()
    .describe("Provider id of the number (Twilio `PN…` sid)."),
  createdAt: z.date(),
})

export type SmsChannelResource = z.infer<typeof smsChannelResource>

import { channelIntegrationChannels } from "@chatbotx.io/business"
import { messengerConnectedWith } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const channelIntegrationResource = z.object({
  id: z.string().describe("Channel integration id."),
  channel: channelIntegrationChannels,
  inboxId: z.string().describe("Inbox this channel feeds. See `inboxes.list`."),
  name: z.string().describe("Display name (page, account or number name)."),
  externalId: z
    .string()
    .describe(
      "Vendor account id: WhatsApp phone number id, Messenger page id, Instagram id, Zalo OA id or TikTok open id.",
    ),
  wabaId: z.string().nullable().describe("WhatsApp Business Account id."),
  displayPhoneNumber: z.string().nullable().describe("WhatsApp phone number."),
  username: z.string().nullable().describe("Instagram username."),
  coexistEnabled: z.boolean().describe("Whether coexistence sync is enabled."),
  isCoexist: z
    .boolean()
    .nullable()
    .describe(
      "WhatsApp only: number is also used in the WhatsApp Business app.",
    ),
  hasCapiScope: z
    .boolean()
    .describe(
      "Legacy cached flag: whether the channel's own Meta token was granted the Conversions API permission. Prefer `capiConnected`.",
    ),
  capiConnected: z
    .boolean()
    .describe(
      "Whether the Conversions API is set up for this channel: a dataset is set, it was not disconnected, and either a dedicated token was connected from Conversions → Destinations in the builder (or pasted with `connectCustomCapi`) or the channel (connected earlier) still sends with its own token. A channel that is not set up reads false even if the worker would create its dataset on the first event.",
    ),
  datasetId: z.string().nullable().describe("Meta dataset id for CAPI."),
  capiTestEventCode: z
    .string()
    .nullable()
    .describe(
      "Events Manager test code; while set, CAPI events also appear in Test Events. Meta may use them for targeting and ad measurement. Remove the code after testing.",
    ),
  capiDisconnected: z
    .boolean()
    .describe("Whether Conversions API was disconnected for this channel."),
  syncTagEnabledAt: z
    .date()
    .nullable()
    .describe("When tag sync was enabled; null when off or unsupported."),
  handoverResumeFlowId: z
    .string()
    .nullable()
    .describe(
      "WhatsApp/Messenger: flow that runs when a partner hands a conversation back. Change it with `updateHandoverResumeFlow` of the same channel group (e.g. `whatsappChannels.updateHandoverResumeFlow`).",
    ),
  tokenRefreshError: z
    .string()
    .nullable()
    .describe(
      "Set when the stored token needs the user to reconnect. For a Messenger channel with `connectedWith` `system_user` there is no login to reconnect: paste a new System User token with `messengerChannels.updateSystemUserToken`.",
    ),
  connectedWith: messengerConnectedWith
    .nullable()
    .describe(
      "Messenger only (null for other channels): `facebook_login` for a Page connected by logging in with Facebook, `system_user` for a Page connected with a pasted Meta System User token. A `system_user` Page is not refreshed or reconnected with a login: its token is replaced by hand with `messengerChannels.updateSystemUserToken`, and it keeps working only while Meta accepts that token (an expiring or revoked token stops it).",
    ),
  adsEligible: z
    .boolean()
    .describe(
      "Whether this channel can be used for click-to-message ads. Instagram accounts connected through native Instagram login are not eligible; only Facebook-login accounts are.",
    ),
})

export const channelIntegrationIdRequest = z.object({
  id: zodBigintAsString().describe(
    "Channel integration id. Get it from the `list` operation of the same channel group, e.g. `whatsappChannels.list`.",
  ),
})

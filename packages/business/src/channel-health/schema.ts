import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const channelHealthStatuses = z.enum([
  "ok",
  "warning",
  "error",
  "unknown",
])
export type ChannelHealthStatus = z.infer<typeof channelHealthStatuses>

/**
 * Every row a health panel can show. One list for all channels: a channel
 * fills the rows it can read and leaves the rest out. The order here is the
 * display order (checks, then facts from audience to permissions).
 */
export const channelHealthItemKeys = z.enum([
  // Checks: can the channel deliver?
  "connection",
  "token",
  "tokenExpiresAt",
  "dataAccessExpiresAt",
  "webhook",
  "webhookError",
  "pendingUpdates",
  "qualityRating",
  "nameStatus",
  "accountStatus",
  "lastPollError",
  // Facts: audience, then who the account is, then how it runs.
  "totalContacts",
  "followers",
  "mediaCount",
  "category",
  "accountType",
  "verified",
  "phoneNumber",
  "messagingLimit",
  "chatMode",
  "provider",
  "webhookUrl",
  "lastPolledAt",
  "connectedAt",
  "scopes",
])
export type ChannelHealthItemKey = z.infer<typeof channelHealthItemKeys>

export const channelHealthItem = z.object({
  key: channelHealthItemKeys,
  status: channelHealthStatuses
    .nullable()
    .describe("Health of this row; null for a plain fact (a follower count)."),
  value: z
    .string()
    .nullable()
    .describe(
      "The value as the channel reports it (an ISO date for `*At` keys).",
    ),
  detail: z
    .string()
    .nullable()
    .describe("Extra context, such as the channel's error message."),
})
export type ChannelHealthItem = z.infer<typeof channelHealthItem>

export const channelHealthAccount = z.object({
  name: z.string().describe("Account / page name."),
  externalId: z
    .string()
    .nullable()
    .describe("The id on the channel (Facebook Page id, bot id, OA id…)."),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  profileUrl: z.string().nullable(),
})
export type ChannelHealthAccount = z.infer<typeof channelHealthAccount>

export const channelHealthSources = z.enum(["live", "database"])

export const channelHealthErrorTypes = z.enum(["authorization", "api"])

export const channelHealthError = z.object({
  type: channelHealthErrorTypes.describe(
    "`authorization`: the stored token was refused, reconnect the channel. `api`: the channel could not be read now, retry later.",
  ),
  message: z.string(),
})
export type ChannelHealthError = z.infer<typeof channelHealthError>

export const channelHealthResource = z.object({
  inboxId: z.string(),
  channel: z.string(),
  checkedAt: z
    .string()
    .describe("When the channel was read (ISO 8601); cached up to 10 minutes."),
  source: channelHealthSources.describe(
    "`live`: read from the channel's API. `database`: the channel has no readable API, so stored data only.",
  ),
  account: channelHealthAccount,
  items: z.array(channelHealthItem),
  error: channelHealthError.nullable(),
})
export type ChannelHealth = z.infer<typeof channelHealthResource>

/** What a channel reader returns; the service adds the inbox and the read time. */
export type ChannelHealthReading = Omit<
  ChannelHealth,
  "inboxId" | "channel" | "checkedAt"
> & {
  /** The name to store on the inbox after a refresh; null keeps it. */
  syncName: string | null
}

export const channelHealthRequest = z.object({
  workspaceId: zodBigintAsString(),
  inboxId: zodBigintAsString(),
})
export type ChannelHealthRequest = z.infer<typeof channelHealthRequest>

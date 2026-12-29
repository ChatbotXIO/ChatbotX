import {
  connectLinkBundleStatuses,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const connectLinkBundleResource = z.object({
  id: z.string(),
  name: z.string(),
  status: connectLinkBundleStatuses.describe(
    "`active` (people can connect), `expired` or `turned_off` (read-only, cannot be reopened).",
  ),
  providers: z.array(integrationTypes).describe("Channels the link offers."),
  unavailableProviders: z
    .array(integrationTypes)
    .describe(
      "Channels on the link that this workspace no longer offers (for example hidden by its plan). They are skipped on the hosted page and can still be removed with `connectLinkBundles.update`.",
    ),
  revision: z
    .number()
    .int()
    .describe(
      "Pass as `expectedRevision` to `connectLinkBundles.update` or `connectLinkBundles.rotate`.",
    ),
  connectedAccountCount: z
    .number()
    .int()
    .describe("Accounts connected through this link that are still connected."),
  lastOpenedAt: z
    .string()
    .nullable()
    .describe("When someone last opened the link page, at most once a minute."),
  expiresAt: z
    .string()
    .nullable()
    .describe("Null when the link lasts until it is turned off."),
  createdAt: z.string(),
})
export type ConnectLinkBundleResource = z.infer<
  typeof connectLinkBundleResource
>

export const connectLinkBundleDetailResource = connectLinkBundleResource.extend(
  {
    url: z
      .string()
      .nullable()
      .describe(
        "Shareable link; it is the credential, send it to the person who owns the accounts. Only a full-access token receives it, and only while the link is `active`; otherwise null. Null on an idempotent replay too: read it again with `connectLinkBundles.get`.",
      ),
  },
)

export type ConnectLinkBundleDetailResource = z.infer<
  typeof connectLinkBundleDetailResource
>

export const connectLinkBundleListResource = z.object({
  data: z.array(connectLinkBundleResource),
  nextCursor: z.string().nullable(),
})

export const connectLinkBundleAccountResource = z.object({
  id: z.string(),
  provider: integrationTypes,
  connectionId: z
    .string()
    .describe("The connection (channel) created by this account."),
  displayName: z.string().describe("Current name of the connected account."),
  connectedAt: z.string().nullable(),
})

export type ConnectLinkBundleAccountResource = z.infer<
  typeof connectLinkBundleAccountResource
>

export const connectLinkBundleAccountListResource = z.object({
  data: z.array(connectLinkBundleAccountResource),
  nextCursor: z.string().nullable(),
})

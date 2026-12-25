import { systemUserReplaceConflictReasons } from "@chatbotx.io/business/integration-messenger/system-user-auth"
import {
  connectedWhereScopes,
  connectSessionOutcomeSchema,
  messengerConnectedWith,
  systemUserAppSources,
  systemUserConnectOutcomes,
  systemUserConnectWarnings,
  systemUserPageOutcomes,
  systemUserPageUnavailableReasons,
  systemUserPermissionDiff,
  systemUserTokenTargets,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/** Most Pages one `connectWithSystemUserToken` call connects: each is connected one after the other, then its follow-ups run. */
export const MAX_SYSTEM_USER_CONNECT_PAGES = 20

/** A System User token is a long opaque string; this only bounds a hostile body. */
const MAX_ACCESS_TOKEN_LENGTH = 2048

const accessTokenField = z
  .string()
  .trim()
  .min(1)
  .max(MAX_ACCESS_TOKEN_LENGTH)
  .describe(
    "A Meta System User access token: Meta Business Suite → Business settings → Users → System users → pick the System User → Generate token. Pick the Meta app of this account (the platform's Meta app, or a Meta app of your own) and tick pages_show_list, pages_messaging, pages_manage_metadata and pages_read_engagement. The System User needs the Page assigned with Full control (or at least Messaging). Set Token expiration to Never: an expiring token makes its Pages stop working when it lapses, because it cannot be refreshed. The token is verified with Meta and never stored or returned: only each Page's own token is kept.",
  )

const systemUserApp = z.object({
  appId: z.string().describe("Meta app id the token was issued to."),
  source: systemUserAppSources.describe(
    "`platform`: the platform's Meta app (a reseller's on a white-label). `ownApp`: the Meta app saved by the account owner in the builder.",
  ),
})

const systemUserPagePreview = z.object({
  pageId: z.string().describe("Facebook Page id."),
  name: z.string().describe("Page name."),
  selectable: z
    .boolean()
    .describe("Whether the Page can be connected with this token."),
  unavailableReason: systemUserPageUnavailableReasons
    .nullable()
    .describe(
      "Why it cannot be connected: `missingPageToken` (Meta gave no Page token) or `missingTask` (the System User lacks the MESSAGING task on the Page: assign the Page with Full control). Null when selectable.",
    ),
  connectedWhere: connectedWhereScopes
    .nullable()
    .describe(
      "Where the Page is already connected: `this_workspace` (see `integrationId`), `other_workspace` (it cannot be connected here; not selectable), or null.",
    ),
  integrationId: zodBigintAsString()
    .nullable()
    .describe(
      "Messenger channel id when `connectedWhere` is `this_workspace`, for the other `messengerChannels` routes.",
    ),
})

const systemUserTokenDetails = {
  tokenExpiresAt: z
    .number()
    .int()
    .nullable()
    .describe(
      "When the pasted token expires, in Unix seconds: 0 means it never expires, null that Meta did not say. A token that expires cannot be refreshed: the Pages stop working when it lapses, so generate one with Token expiration: Never.",
    ),
  app: systemUserApp,
  systemUserId: z.string().describe("The System User the token acts as."),
  grantedScopes: z
    .array(z.string())
    .nullable()
    .describe(
      "Permissions the token grants; null when Meta did not report them (unknown, not none).",
    ),
}

export const systemUserPreviewResult = z.object({
  mode: z.literal("preview"),
  ...systemUserTokenDetails,
  missingOptionalScopes: z
    .array(z.string())
    .nullable()
    .describe(
      "Optional permissions the token lacks that unlock more features (publishing posts, comment replies, ads, lead ads, conversions, marketing messages, catalog); null when `grantedScopes` is unknown. They do not block connecting.",
    ),
  pages: z.array(systemUserPagePreview),
})
export type SystemUserPreviewResult = z.infer<typeof systemUserPreviewResult>

const systemUserConnectedPage = z.object({
  pageId: z.string().describe("Facebook Page id."),
  name: z.string().describe("Page name."),
  outcome: systemUserConnectOutcomes.describe(
    "`connected`; `alreadyConnected` (this workspace; `integrationId` is set); `connectedInAnotherWorkspace`; `notListed` (the System User cannot see the Page); `missingTask` / `missingPageToken` (see the preview); `quotaExceeded` (the plan's channel limit); `failed` (see `failureReason` and `detail`).",
  ),
  warning: systemUserConnectWarnings
    .nullable()
    .describe(
      "Set on a connected Page: `subscriptionFailed` (saved, but Meta's webhook subscription failed so messages may not arrive: call `messengerChannels.updateSystemUserToken` again with the same token and `applyTo: page`, which re-subscribes the Page) or `followUpFailed` (the branding menu, logo or tag scan failed; the Page works).",
    ),
  integrationId: zodBigintAsString()
    .nullable()
    .describe(
      "Messenger channel id of a connected or already connected Page, for the other `messengerChannels` routes.",
    ),
  failureReason: connectSessionOutcomeSchema.shape.reason
    .nullable()
    .describe("Why a `failed` outcome failed."),
  detail: z
    .string()
    .nullable()
    .describe("A human-readable explanation, when there is one."),
})

export const systemUserConnectResult = z.object({
  mode: z.literal("connect"),
  ...systemUserTokenDetails,
  pages: z.array(systemUserConnectedPage),
})
export type SystemUserConnectResult = z.infer<typeof systemUserConnectResult>

export const connectWithSystemUserTokenRequest = z.object({
  accessToken: accessTokenField,
  pageIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MAX_SYSTEM_USER_CONNECT_PAGES)
    .optional()
    .describe(
      `Facebook Page ids to connect (1 to ${MAX_SYSTEM_USER_CONNECT_PAGES}, duplicates ignored), from a previous call without \`pageIds\`. Omit to only preview: no Page is connected and the Pages the token can reach are listed.`,
    ),
})

export const connectWithSystemUserTokenResponse = z.discriminatedUnion("mode", [
  systemUserPreviewResult,
  systemUserConnectResult,
])

export const updateSystemUserTokenRequest = z.object({
  id: zodBigintAsString().describe(
    "Messenger channel (integration) id of the Page whose token is replaced. Get it from `messengerChannels.list`.",
  ),
  accessToken: accessTokenField,
  applyTo: systemUserTokenTargets
    .default("page")
    .describe(
      "`page` (default) updates only this Page. `same_system_user` also updates every other Page of this workspace connected with the same System User and app that the token lists.",
    ),
  dryRun: z
    .boolean()
    .default(false)
    .describe(
      "When true nothing is saved: each Page reports what would happen, with the permission changes.",
    ),
})

const systemUserUpdatedPage = z.object({
  integrationId: zodBigintAsString(),
  pageId: z.string(),
  name: z.string(),
  outcome: systemUserPageOutcomes.describe(
    "`updated`; `subscriptionFailed` (token saved, webhook re-subscription failed: call this again with the same token and `applyTo: page` to retry the subscription); `notListed` / `missingTask` / `missingPageToken` (the token cannot use this Page; nothing changed); `quotaExceeded` (the plan's channel limit stopped this Page; the others are still updated); `failed` (unexpected error on this Page; nothing changed); `conflict` (see `conflictReason`; nothing changed).",
  ),
  conflictReason: systemUserReplaceConflictReasons.nullable(),
  previouslyConnectedWith: messengerConnectedWith.describe(
    "How the Page was connected before this update.",
  ),
  permissions: systemUserPermissionDiff,
})

export const updateSystemUserTokenResponse = z.object({
  dryRun: z.boolean(),
  app: systemUserApp,
  systemUserId: z.string(),
  tokenExpiresAt: systemUserTokenDetails.tokenExpiresAt,
  pages: z.array(systemUserUpdatedPage),
})
export type UpdateSystemUserTokenResponse = z.infer<
  typeof updateSystemUserTokenResponse
>

// The builder's view of the own Meta app (private only).

export const ownMetaAppWorkspaceRequest = z.object({
  workspaceId: z.string(),
})

export const ownMetaAppResource = z.object({
  appId: z.string(),
  webhookUrl: z
    .string()
    .describe("Callback URL to enter under Webhooks in the Meta app."),
  verifyToken: z
    .string()
    .describe("Verify token to enter next to the callback URL."),
})
export type OwnMetaAppResource = z.infer<typeof ownMetaAppResource>

export const getOwnMetaAppResponse = z.object({
  app: ownMetaAppResource.nullable(),
})

// Picker session for the builder (private only).

/** A pasted token in a workspace: the builder's token check and its Page picker start. */
export const systemUserTokenWorkspaceRequest = z.object({
  workspaceId: z.string(),
  accessToken: accessTokenField,
})

export const startSystemUserConnectSessionResponse = z.object({
  selectPath: z
    .string()
    .describe("Application-relative path of the Page picker for this session."),
})

export const updateSystemUserTokenPrivateRequest =
  updateSystemUserTokenRequest.extend({ workspaceId: z.string() })

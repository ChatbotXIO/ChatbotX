import { facebookPageHelperAccountStatuses } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const commentHelperChannelIdSchema = zodBigintAsString().describe(
  "Messenger channel (integration) id. Get it from `messengerChannels.list`.",
)

export const commentHelperSettingsSchema = z.object({
  commentHelperEnabled: z
    .boolean()
    .describe(
      "Answer and like this page's comments with its helper accounts instead of the page admin's account. Covers comment automations (public replies and likes).",
    ),
  commentHelperForInboxReplies: z
    .boolean()
    .describe(
      "Also use the helper accounts for comment replies sent from the Inbox or the API. Direct messages always use the page's own account.",
    ),
  commentHelperFallbackToMainToken: z
    .boolean()
    .describe(
      "When no helper account can be used: `true` sends with the page's own account, `false` (default) does not send, to protect the admin account.",
    ),
})

export const commentHelperAccountResource = z.object({
  id: zodBigintAsString(),
  facebookUserId: z.string(),
  facebookUserName: z.string(),
  status: z
    .enum(facebookPageHelperAccountStatuses)
    .describe(
      "`active` is used for sends; `cooling` is resting after a Facebook rate limit until `cooldownUntil`; `revoked` (token refused) and `error` (lost its role on the page) need a reconnect.",
    ),
  cooldownUntil: z.date().nullable(),
  lastError: z.string().nullable(),
  lastUsedAt: z.date().nullable(),
  useCount: z.number().int(),
  createdAt: z.date(),
})

export const commentHelperOverviewResource = z.object({
  settings: commentHelperSettingsSchema,
  limit: z.number().int().describe("Most helper accounts one page may hold."),
  items: z.array(commentHelperAccountResource),
})

export const commentHelperConnectLinkRequest = z.object({
  id: commentHelperChannelIdSchema,
  reconnect: z
    .boolean()
    .default(false)
    .describe(
      "`true` to refresh an account the page already has (allowed even when the page is full).",
    ),
})

export const patchCommentHelperSettingsRequest = commentHelperSettingsSchema
  .partial()
  .extend({ id: commentHelperChannelIdSchema })

export const removeCommentHelperRequest = z.object({
  id: commentHelperChannelIdSchema,
  helperId: zodBigintAsString().describe(
    "Helper account id. Get it from `messengerChannels.getCommentHelpers`.",
  ),
})

export const commentHelperInviteResource = z.object({
  id: zodBigintAsString(),
  expiresAt: z.date().describe("The link stops working after this time."),
  createdAt: z.date(),
})

export const createdCommentHelperInviteResource = z.object({
  id: zodBigintAsString(),
  url: z
    .string()
    .describe(
      "The invite link. Send it to the person who owns the helper Facebook account; it is shown only once.",
    ),
  expiresAt: z.date(),
})

export const revokeCommentHelperInviteRequest = z.object({
  id: commentHelperChannelIdSchema,
  inviteId: zodBigintAsString().describe(
    "Invite id. Get it from `messengerChannels.listCommentHelperInvites`.",
  ),
})

import {
  commentExcludeKeywordsTypes,
  commentHideCommentsSchema,
  commentIncludeKeywordsSchema,
  commentReplyGateOptionsSchema,
} from "@chatbotx.io/database/partials"
import {
  commentAutomationModel,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import z from "zod"
import {
  automationInboxIdResourceSchema,
  postAccountInboxIdSchema,
} from "@/features/shared/comment-automation/schema/account"
import { commentAutomationSharedResourceFields } from "@/features/shared/comment-automation/schema/automation-fields"

const threadsReplySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("none"),
    value: z.null(),
  }),
  z.object({
    type: z.literal("text"),
    value: z.string(),
    values: z.array(z.object({ value: z.string() })).optional(),
  }),
  z.object({
    type: z.literal("flow"),
    value: z.string(),
  }),
  z.object({
    type: z.literal("AIAgent"),
    value: z.string(),
  }),
])

export const threadsCommentResource = createSelectSchema(
  commentAutomationModel,
  {
    id: z.string(),
    workspaceId: z.string(),
    inboxId: automationInboxIdResourceSchema,
    post: z.object({
      type: z.enum(["all", "postIds", "hashtags"]),
      value: z.array(z.string()),
    }),
    privateReply: z.object({
      type: z.literal("none"),
      value: z.null(),
    }),
    publicReply: threadsReplySchema,
    includeKeywords: commentIncludeKeywordsSchema,
    excludeKeywords: z.array(z.string()),
    excludeKeywordsType: commentExcludeKeywordsTypes,
    options: commentReplyGateOptionsSchema.extend({
      replyToNewContactsOnly: z.boolean(),
      replyOncePerUserPerPost: z.boolean(),
      likeUserComment: z.boolean(),
      replyToUsersWhoCommentedOnOtherPosts: z.boolean(),
      ignoreCommentReplies: z.boolean(),
      trackUserTags: z.boolean(),
      onlyCommentsWithImage: z.boolean().optional(),
    }),
    hideComments: commentHideCommentsSchema,
    ...commentAutomationSharedResourceFields,
    replyAfter: z.object({
      type: z.enum([
        "immediately",
        "seconds",
        "minutes",
        "hours",
        "randomWithin3Minutes",
        "randomWithin5Minutes",
        "randomWithin10Minutes",
        "randomWithin20Minutes",
        "randomWithin30Minutes",
        "randomWithin60Minutes",
      ]),
      value: z.number(),
    }),
  },
)

export type ThreadsCommentResource = z.infer<typeof threadsCommentResource>

export const listThreadsPostsResponse = z.object({
  posts: z
    .array(
      z.object({
        id: z.string(),
        message: z.string().optional(),
        full_picture: z.string().optional(),
        created_time: z.string(),
        permalink_url: z.string().optional(),
        accountId: z.string(),
        inboxId: postAccountInboxIdSchema,
      }),
    )
    .describe("Recent posts across every connected Threads account."),
  accounts: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .describe("Connected Threads accounts the posts belong to."),
})

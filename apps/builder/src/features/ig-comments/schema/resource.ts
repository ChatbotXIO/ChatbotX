import {
  commentExcludeKeywordsTypes,
  commentHideCommentsSchema,
  commentIncludeKeywordsSchema,
  commentOptionsSchema,
  commentPostSchema,
  commentReplyAfterSchema,
  commentReplySchema,
} from "@chatbotx.io/database/partials"
import {
  commentAutomationModel,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import z from "zod"
import { automationInboxIdResourceSchema } from "@/features/shared/comment-automation/schema/account"
import { commentAutomationSharedResourceFields } from "@/features/shared/comment-automation/schema/automation-fields"

export const igCommentResource = createSelectSchema(commentAutomationModel, {
  id: z.string(),
  workspaceId: z.string(),
  inboxId: automationInboxIdResourceSchema,
  folderId: z.string().nullish(),
  post: commentPostSchema,
  privateReply: commentReplySchema,
  publicReply: commentReplySchema,
  includeKeywords: commentIncludeKeywordsSchema,
  excludeKeywords: z.array(z.string()),
  excludeKeywordsType: commentExcludeKeywordsTypes,
  options: commentOptionsSchema,
  hideComments: commentHideCommentsSchema,
  replyAfter: commentReplyAfterSchema,
  ...commentAutomationSharedResourceFields,
})
export type IgCommentResource = z.infer<typeof igCommentResource>

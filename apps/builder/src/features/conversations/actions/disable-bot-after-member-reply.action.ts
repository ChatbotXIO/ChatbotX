"use server"

import { conversationService } from "@chatbotx.io/business"
import {
  bulkUpdateIdsRequest,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import { assertConversationAccessForCaller } from "@/lib/public-api/member-scope"
import { workspaceActionClient } from "@/lib/safe-action"

/**
 * Pauses the bot after a member sent a message from the Inbox. Same as
 * `disableBotAction`, but the pause is recorded as `memberReply` instead of a
 * deliberate `manual` hand-off. Member scope applies: a member limited to
 * assigned conversations gets a 404 for any other conversation.
 */
export const disableBotAfterMemberReplyAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(bulkUpdateIdsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    const caller = {
      workspace: ctx.workspace,
      member: ctx.workspaceMember,
      user: ctx.user,
    }
    await Promise.all(
      parsedInput.ids.map((id) =>
        assertConversationAccessForCaller(caller, id),
      ),
    )
    return await conversationService.setBotEnabledByIds({
      workspaceId,
      ids: parsedInput.ids,
      botEnabled: false,
      botPauseReason: "memberReply",
      userId: ctx.user.id,
      triggerContext: {
        triggerSource: "api",
        triggerHandler: "disableBotAfterMemberReplyAction",
        triggerType: "conversation_transferred_to_human",
      },
    })
  })

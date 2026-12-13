"use server"

import { conversationService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { assertConversationAccessForCaller } from "@/lib/public-api/member-scope"
import { workspaceActionClient } from "@/lib/safe-action"

export const setOrderMarkAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(z.object({ marked: z.boolean() }))
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, conversationId],
      parsedInput,
      ctx,
    }) => {
      // Member scope applies: an agent limited to assigned conversations gets
      // a 404 for any other conversation, same as the public API.
      const conversation = await assertConversationAccessForCaller(
        {
          workspace: ctx.workspace,
          member: ctx.workspaceMember,
          user: ctx.user,
        },
        conversationId,
      )
      return await conversationService.applyOrderMark({
        workspaceId,
        conversation,
        marked: parsedInput.marked,
      })
    },
  )

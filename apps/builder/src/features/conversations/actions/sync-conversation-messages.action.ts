"use server"

import { conversationService } from "@chatbotx.io/business"
import {
  type ConversationMessageResyncResult,
  resyncConversationMessages,
} from "@chatbotx.io/channel-registry/coexist/contact-resync"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { requireContactAccessForMember } from "@/features/contacts/permissions"
import { workspaceActionClient } from "@/lib/safe-action"

const syncConversationMessagesRequest = z.object({
  conversationId: zodBigintAsString(),
})

/**
 * Inbox "sync messages" button: reads the conversation's Messenger/Instagram
 * threads back from Meta and stores what the server missed (same operation as
 * the public `conversations.syncMessages`). Same access gate as the other
 * per-conversation actions. Bound as `.bind(null, workspaceId)`.
 */
export const syncConversationMessagesAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(syncConversationMessagesRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
      ctx,
    }): Promise<ConversationMessageResyncResult> => {
      const conversation = await conversationService.findByOrFail({
        where: { id: parsedInput.conversationId, workspaceId },
      })
      await requireContactAccessForMember({
        permissions: ctx.workspaceMemberPermissions,
        userId: ctx.user.id,
        workspaceId,
        contactId: conversation.contactId,
      })
      return await resyncConversationMessages({
        workspaceId,
        conversation,
        depth: "history",
      })
    },
  )

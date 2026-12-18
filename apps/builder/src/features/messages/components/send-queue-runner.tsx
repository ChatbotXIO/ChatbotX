"use client"

import { useAction } from "next-safe-action/hooks"
import { useCallback } from "react"
import { toast } from "sonner"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { disableBotAfterMemberReplyAction } from "@/features/conversations/actions/disable-bot-after-member-reply.action"
import { useCacheBotStates } from "@/features/conversations/hooks/use-cache-bot-states"
import { isConversationActive } from "@/features/conversations/utils/bot-state"
import { useWorkspaceId } from "@/hooks/routing"
import { useAttachmentUploadRunner } from "../lib/use-attachment-upload-runner"
import { useSendQueueRunner } from "../lib/use-send-queue-runner"

/**
 * Mounted once beside `ChatRealtime`, outside the panes: on mobile the message
 * pane unmounts when the user goes back to the list, and queued messages must
 * keep going out, and so must the uploads of messages with files. Once the server has queued a message, a human reply pauses
 * the conversation's bot.
 */
export function SendQueueRunner() {
  const workspaceId = useWorkspaceId()
  const conversations = useChatStore((state) => state.conversations)

  const cacheBotStates = useCacheBotStates()

  const { execute: disableBot } = useAction(
    disableBotAfterMemberReplyAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => cacheBotStates(data),
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const onSubmitted = useCallback(
    (conversationId: string) => {
      const target = conversations.find((item) => item.id === conversationId)
      if (target && isConversationActive(target)) {
        disableBot({ ids: [target.id] })
      }
    },
    [conversations, disableBot],
  )

  // Files are uploaded here, not in the composer: the message pane unmounts on
  // mobile when the agent goes back to the list, and the upload must go on.
  const { onBatchPartStarted, onBatchPartFailed } = useAttachmentUploadRunner()

  useSendQueueRunner({
    onSubmitted,
    onBatchPartStarted,
    onBatchPartFailed,
  })
  return null
}

"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { isMessageResyncChannel } from "@chatbotx.io/utils/channel"
import { useQueryClient } from "@tanstack/react-query"
import { RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { INBOX_MESSAGES_PER_PAGE } from "../../chat/store/chat-store"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { syncConversationMessagesAction } from "../actions/sync-conversation-messages.action"
import type { ListConversationItemResource } from "../schema/resource"

type SyncMessagesButtonProps = {
  conversation: ListConversationItemResource
}

/**
 * Reads the conversation's Messenger/Instagram threads back from Meta and
 * stores the messages a lost webhook dropped (`conversations.syncMessages`).
 * Rendered only for a conversation with a Messenger or Instagram inbox.
 */
export function SyncMessagesButton({ conversation }: SyncMessagesButtonProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const reloadMessages = useChatStore((state) => state.reloadMessages)

  // Pages written before a failure are stored too, so the thread and the
  // contact panel are refreshed whatever the outcome.
  const refresh = async () => {
    // A phone number or email found in the messages may now be saved.
    await queryClient.invalidateQueries({
      queryKey: orpc.contactsAPIs.getContactAuthenticatedAPI.key(),
    })
    await reloadMessages(workspaceId, conversation.id, INBOX_MESSAGES_PER_PAGE)
  }

  const { execute, isExecuting } = useAction(
    syncConversationMessagesAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        const count = data?.importedMessages ?? 0
        toast.success(
          count === 0
            ? t("actions.syncMessagesUpToDate")
            : t("actions.syncMessagesDone", { count }),
        )
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
      onSettled: refresh,
    },
  )

  const canSync = conversation.contactInboxes.some((contactInbox) =>
    isMessageResyncChannel(contactInbox.channel),
  )
  if (!canSync) {
    return null
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={t("actions.syncMessages")}
            className="shrink-0"
            disabled={isExecuting}
            onClick={() => execute({ conversationId: conversation.id })}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RefreshCwIcon
              aria-hidden
              className={isExecuting ? "animate-spin" : undefined}
            />
          </Button>
        }
      />
      <TooltipContent>{t("actions.syncMessages")}</TooltipContent>
    </Tooltip>
  )
}

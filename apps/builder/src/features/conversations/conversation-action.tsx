"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import {
  CircleCheckBigIcon,
  EllipsisVerticalIcon,
  EyeOffIcon,
  FlagOffIcon,
  RotateCcwIcon,
  ShoppingBagIcon,
  TrashIcon,
  UserLockIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { useChatStore } from "../chat/store/chat-store-provider"
import { blockContactAction } from "../contacts/actions/block-contact.action"
import { unblockContactAction } from "../contacts/actions/unblock-contact.action"
import DeleteContactDialog from "../contacts/components/remove-contact-dialog"
import { archiveConversationAction } from "./actions/archive-conversation.action"
import { followConversationAction } from "./actions/follow-conversation.action"
import { setOrderMarkAction } from "./actions/set-order-mark.action"
import { unarchiveConversationAction } from "./actions/unarchive-conversation.action"
import { unfollowConversationAction } from "./actions/unfollow-conversation.action"
import { FollowUpFlagIcon } from "./follow-up-flag-icon"
import { useMarkConversationUnread } from "./hooks/use-mark-conversation-unread"
import type { ListConversationItemResource } from "./schema/resource"

type ConversationActionProps = {
  conversation: ListConversationItemResource
}

export function ConversationAction({ conversation }: ConversationActionProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()

  const {
    deleteConversation,
    updateConversation,
    resetState: resetConversationState,
    loadMoreConversations,
    leaveActiveConversation,
  } = useChatStore((state) => state)

  const { execute: followUpFn, isExecuting: isFollowingUp } = useAction(
    followConversationAction.bind(null, workspaceId, conversation.id),
    {
      onSuccess: () => {
        updateConversation(conversation.id, {
          followed: true,
        })
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const { execute: removeFollowUpFn, isExecuting: isRemovingFollowUp } =
    useAction(
      unfollowConversationAction.bind(null, workspaceId, conversation.id),
      {
        onSuccess: () => {
          updateConversation(conversation.id, {
            followed: false,
          })
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
    )

  // Comment threads only: a direct or email conversation carries no order mark.
  const isCommentThread =
    conversationKindOfSource(conversation.sourceId) === "comment"
  const isOrderMarked = Boolean(conversation.orderMarkedAt)
  // The action lives here, not in the menu item: the menu unmounts its items
  // when it closes, which would drop the result of a request still running.
  // This component stays mounted when another thread opens, and useAction reads
  // its callbacks from the latest render, so a callback would apply the answer
  // to the thread now shown. The result is handled here instead, against the
  // id captured at click time, and the pending state is kept per thread.
  const { executeAsync: setOrderMarkAsync } = useAction(
    setOrderMarkAction.bind(null, workspaceId, conversation.id),
  )
  const [orderMarkPendingId, setOrderMarkPendingId] = useState<string | null>(
    null,
  )
  const isSettingOrderMark = orderMarkPendingId === conversation.id
  const setOrderMark = async (marked: boolean) => {
    const conversationId = conversation.id
    setOrderMarkPendingId(conversationId)
    try {
      const result = await setOrderMarkAsync({ marked })
      if (result?.data) {
        updateConversation(conversationId, {
          orderMarkedAt: result.data.orderMarkedAt,
        })
      } else {
        toast.error(result?.serverError ?? t("inboxFilters.orderMark.error"))
      }
    } catch {
      toast.error(t("inboxFilters.orderMark.error"))
    } finally {
      setOrderMarkPendingId((current) =>
        current === conversationId ? null : current,
      )
    }
  }

  const { markAsUnread, isMarkingUnread } = useMarkConversationUnread(
    conversation.id,
  )

  const { execute: archiveFn, isExecuting: isArchiving } = useAction(
    archiveConversationAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        // updateConversation(conversation.id, {
        //   archivedAt: new Date(),
        // })

        // Reload conversation list
        resetConversationState()
        loadMoreConversations(workspaceId)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const { execute: unarchiveFn, isExecuting: isUnarchiving } = useAction(
    unarchiveConversationAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        // updateConversation(conversation.id, {
        //   archivedAt: null,
        // })

        // Reload conversation list
        resetConversationState()
        loadMoreConversations(workspaceId)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const { execute: blockContactFn, isExecuting: isBlockingContact } = useAction(
    blockContactAction.bind(null, workspaceId, conversation.contactId),
    {
      onSuccess: () => {
        // updateContact(conversation.contactId, {
        //   blockedAt: new Date(),
        // })

        // Reload conversation list
        resetConversationState()
        loadMoreConversations(workspaceId)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const { execute: unblockContactFn } = useAction(
    unblockContactAction.bind(null, workspaceId, conversation.contactId),
    {
      onSuccess: () => {
        // updateContact(conversation.contactId, {
        //   blockedAt: null,
        // })

        // Reload conversation list
        resetConversationState()
        loadMoreConversations(workspaceId)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button aria-label={t("actions.moreOptions")} variant="ghost">
            <EllipsisVerticalIcon />
          </Button>
        }
      />
      <DropdownMenuContent className="w-56">
        {conversation.followed ? (
          <DropdownMenuItem
            disabled={isRemovingFollowUp}
            onClick={() => removeFollowUpFn()}
          >
            <FlagOffIcon />
            {t("actions.removeFromFollowUp")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={isFollowingUp}
            onClick={() => followUpFn()}
          >
            <FollowUpFlagIcon />
            {t("actions.markAsFollowUp")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={isMarkingUnread}
          onClick={() => markAsUnread()}
        >
          <EyeOffIcon />
          {t("actions.markAsUnread")}
        </DropdownMenuItem>
        {conversation.archivedAt ? (
          <DropdownMenuItem
            disabled={isUnarchiving}
            onClick={() =>
              leaveActiveConversation(() =>
                unarchiveFn({ ids: [conversation.id] }),
              )
            }
          >
            <RotateCcwIcon />
            {t("inboxFilters.tasks.reopen")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={isArchiving}
            onClick={() =>
              leaveActiveConversation(() =>
                archiveFn({ ids: [conversation.id] }),
              )
            }
          >
            <CircleCheckBigIcon />
            {t("inboxFilters.tasks.complete")}
          </DropdownMenuItem>
        )}
        {isCommentThread && (
          <DropdownMenuItem
            disabled={isSettingOrderMark}
            onClick={() => setOrderMark(!isOrderMarked)}
          >
            <ShoppingBagIcon />
            {t(
              isOrderMarked
                ? "inboxFilters.orderMark.unmark"
                : "inboxFilters.orderMark.mark",
            )}
          </DropdownMenuItem>
        )}
        {conversation.contact?.blockedAt ? (
          <DropdownMenuItem
            onClick={() => leaveActiveConversation(() => unblockContactFn())}
          >
            <UserLockIcon />
            {t("actions.unblockContact")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={isBlockingContact}
            onClick={() => leaveActiveConversation(() => blockContactFn())}
          >
            <UserLockIcon />
            {t("actions.blockContact")}
          </DropdownMenuItem>
        )}

        <DeleteContactDialog
          ids={[conversation.contact?.id || ""]}
          onSuccess={() => {
            deleteConversation(conversation.id)
          }}
          trigger={
            <DropdownMenuItem
              closeOnClick={false}
              onClick={(e) => e.preventDefault()}
            >
              <TrashIcon className="text-destructive" />
              {t("actions.deleteContact")}
            </DropdownMenuItem>
          }
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

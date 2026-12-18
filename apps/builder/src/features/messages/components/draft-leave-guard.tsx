"use client"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { selectWouldLoseDraftOnLeave } from "@/features/chat/store/chat-store"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { useConversationIdParam } from "@/features/conversations/hooks/use-conversation-id-param"
import { useLeaveGuard } from "@/hooks/use-leave-guard"
import { useComposerDraftStore } from "../store/composer-draft-store"

type DraftLeaveGuardProps = {
  workspaceId: string
}

/**
 * Asks before the agent leaves a conversation whose draft would be dropped
 * (a reply to a comment older than the first page of messages; see
 * `wouldLoseDraftOnLeave`). Two exits, one wording: changing the open
 * conversation is held by `setActiveConversationId` (every caller passes
 * through it) and an action that closes it (Complete, Block) by
 * `leaveActiveConversation`, both answered here; leaving the page (a link,
 * reload, closing the tab) goes through `useLeaveGuard`. The browser's Back
 * button is not held.
 */
export const DraftLeaveGuard = ({ workspaceId }: DraftLeaveGuardProps) => {
  const t = useTranslations("messages.attachments.leaveWithDraft")
  const conversationIdParam = useConversationIdParam()
  const pendingSwitch = useChatStore((state) => state.pendingConversationSwitch)
  const setActiveConversationId = useChatStore(
    (state) => state.setActiveConversationId,
  )
  const cancelConversationSwitch = useChatStore(
    (state) => state.cancelConversationSwitch,
  )
  const refreshLoadedReview = useChatStore((state) => state.refreshLoadedReview)
  const drafts = useComposerDraftStore((state) => state.drafts)
  const isLossAhead = useChatStore((state) =>
    selectWouldLoseDraftOnLeave(state, drafts),
  )

  const copy = {
    title: t("title"),
    body: t("body"),
    stay: t("stay"),
    leave: t("leave"),
  }
  // Back is not held: the Inbox rewrites its own URL (conversation, filters).
  const { dialog: pageLeaveDialog } = useLeaveGuard(isLossAhead, {
    copy,
    interceptBack: false,
  })

  const leave = () => {
    if (!pendingSwitch) {
      return
    }
    const { targetId, onLeave } = pendingSwitch
    if (onLeave) {
      // An action that closes the thread (Complete, Block): it closes it itself.
      cancelConversationSwitch()
      onLeave()
      return
    }
    setActiveConversationId(targetId, { discardDraft: true })
    if (targetId) {
      conversationIdParam.set(targetId)
      refreshLoadedReview(workspaceId, targetId)
    } else {
      conversationIdParam.clear()
    }
  }

  return (
    <>
      {pageLeaveDialog}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            cancelConversationSwitch()
          }
        }}
        open={pendingSwitch !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{copy.stay}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={leave}
            >
              {copy.leave}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

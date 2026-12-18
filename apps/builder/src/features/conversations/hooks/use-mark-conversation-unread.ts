"use client"

import { useAction } from "next-safe-action/hooks"
import { useCallback, useContext } from "react"
import { toast } from "sonner"
import {
  ChatStoreContext,
  useChatStore,
} from "@/features/chat/store/chat-store-provider"
import { useWorkspaceId } from "@/hooks/routing"
import { unreadConversationAction } from "../actions/unread-conversation.action"
import { registerPendingUnread, waitForPendingRead } from "../lib/pending-reads"
import { useConversationIdParam } from "./use-conversation-id-param"

/**
 * "Mark as Unread" for one conversation.
 *
 * The conversation is pinned as manually-unread before the write so the
 * automatic read paths (thread interaction, leaving the thread) stand down at
 * once. The write waits for a read already in flight, so it cannot be undone
 * by a read landing after it, and is registered *before* that wait so a read
 * issued meanwhile (a deliberate reopen) queues behind the write instead of
 * reusing the older in-flight read.
 *
 * Marking the *open* conversation unread also closes it, through
 * `leaveActiveConversation` (a draft the close would lose asks first): an
 * open thread is by definition read, so leaving it on screen as a bold row
 * would only invite the next interaction to read it straight back. The write
 * is registered before the close so the thread's leave path, which runs in
 * the same commit as the pin and cannot see it yet, stands down.
 *
 * The outcome is handled in the promise chain, not in `useAction` callbacks:
 * those run from the menu's React effects, and the row that owns the menu is
 * virtualized — scrolled out of view before the server answers, the mirror
 * of the server cursor (or the rollback of the pin on failure) would be lost
 * with it.
 */
export function useMarkConversationUnread(conversationId: string) {
  const workspaceId = useWorkspaceId()
  const conversationIdParam = useConversationIdParam()
  const activeConversationId = useChatStore(
    (state) => state.activeConversationId,
  )
  const setActiveConversationId = useChatStore(
    (state) => state.setActiveConversationId,
  )
  const leaveActiveConversation = useChatStore(
    (state) => state.leaveActiveConversation,
  )
  const markManuallyUnread = useChatStore((state) => state.markManuallyUnread)
  const clearManuallyUnread = useChatStore((state) => state.clearManuallyUnread)
  const applyUnreadResult = useChatStore((state) => state.applyUnreadResult)
  const applyMembership = useChatStore((state) => state.applyMembership)
  const chatStoreApi = useContext(ChatStoreContext)

  const { executeAsync, isExecuting } = useAction(
    unreadConversationAction.bind(null, workspaceId, conversationId),
  )

  const markNow = useCallback((): Promise<void> => {
    // Read before the pin: marking hands the kept row back and clears the flag.
    const markedState = chatStoreApi?.getState()
    // A carried row is never handed back (the close drops it), so only a
    // listed row that stopped matching has anything to remove on failure.
    const wasRetained =
      markedState?.retainedConversationId === conversationId &&
      !markedState.isRetainedConversationCarried
    const filtersAtMark = markedState?.filters
    markManuallyUnread(conversationId)
    // A kept row was handed back to the list on the promise of a membership
    // answer. When the write fails none comes, so the row is removed, unless
    // the list moved on meanwhile: a filter change or a reload of the list
    // always replaces the filters object, and a reopened conversation is
    // never removed.
    const dropIfNoLongerKept = () => {
      const state = chatStoreApi?.getState()
      if (
        wasRetained &&
        state &&
        state.filters === filtersAtMark &&
        state.activeConversationId !== conversationId
      ) {
        applyMembership([conversationId], [])
      }
    }
    const write = waitForPendingRead(conversationId)
      .then(() => executeAsync())
      .then(
        (result) => {
          if (result?.data) {
            // null is a real value here (single-message conversation → never
            // read); turning it into "now" would show the row as read locally.
            const { agentLastReadAt } = result.data
            applyUnreadResult(
              conversationId,
              agentLastReadAt ? new Date(agentLastReadAt) : null,
            )
            return
          }
          clearManuallyUnread(conversationId)
          dropIfNoLongerKept()
          if (result?.serverError) {
            toast.error(result.serverError)
          }
        },
        () => {
          // Transport failure: same as `useAction`'s fetchError, which the
          // inbox never surfaces — the row simply stays as it was.
          clearManuallyUnread(conversationId)
          dropIfNoLongerKept()
        },
      )
    registerPendingUnread(conversationId, write)
    if (activeConversationId === conversationId) {
      // The leave confirm already answered: discarding the draft keeps the
      // close from asking a second time.
      setActiveConversationId(null, { discardDraft: true })
      conversationIdParam.clear()
    }
    return write
  }, [
    activeConversationId,
    applyMembership,
    applyUnreadResult,
    clearManuallyUnread,
    conversationId,
    conversationIdParam,
    executeAsync,
    markManuallyUnread,
    setActiveConversationId,
    chatStoreApi,
  ])

  // Marking the open conversation closes it, so a draft the close would lose
  // holds the whole operation behind the leave confirm: Stay leaves no pin and
  // no write behind, Leave runs it once. Another conversation never asks.
  const markAsUnread = useCallback((): Promise<void> => {
    if (activeConversationId !== conversationId) {
      return markNow()
    }
    let write: Promise<void> = Promise.resolve()
    leaveActiveConversation(() => {
      write = markNow()
    })
    return write
  }, [activeConversationId, conversationId, leaveActiveConversation, markNow])

  return { markAsUnread, isMarkingUnread: isExecuting }
}

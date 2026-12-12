"use client"

import { useContext, useEffect, useMemo, useRef } from "react"
import {
  filtersReactTo,
  hasMembershipFilters,
  type InboxFilterSignal,
  needsIntervalRefresh,
} from "@/features/conversations/lib/conversation-filter-url"
import {
  createInboxMembershipRefresher,
  type InboxMembershipRefresher,
} from "@/features/conversations/lib/inbox-membership-refresher"
import { isRetryableInboxRequestError } from "@/features/conversations/lib/inbox-request-error"
import { useWorkspaceRealtimeContext } from "@/features/realtime/workspace-realtime-provider"
import { logger } from "@/lib/log"
import { client } from "@/lib/orpc/orpc"
import { ChatStoreContext, useChatStore } from "./store/chat-store-provider"

/** How often a list filtered by something no realtime event follows (orders, posts) is refreshed, while the tab is visible. */
export const FILTER_REFRESH_INTERVAL_MS = 60_000

export type InboxMembershipSync = {
  /**
   * Conversations an event of this `signal` changed: loaded ones are
   * re-checked, unloaded ones may now belong, so the first page is refreshed.
   * Nothing happens unless one of the list's filters depends on that signal.
   */
  notifyConversations: (
    conversationIds: readonly string[],
    signal: Extract<InboxFilterSignal, "message" | "assignment" | "routing">,
  ) => void
  /** Contacts whose tags changed: their loaded rows are re-checked, and the first page is refreshed while a tag filter is on. */
  notifyContactTags: (contactIds: readonly string[]) => void
}

/**
 * Keeps a filtered conversation list in step with realtime events: a loaded
 * row that stops matching leaves, one that moves is re-sorted, a conversation
 * that starts to match is picked up by the first-page refresh. Events never
 * trigger a request each: ids are coalesced and re-checked in bounded batches
 * (see `createInboxMembershipRefresher`). Lists filtered by orders or posts,
 * which have no event, are also refreshed on an interval while the tab is
 * visible. An unfiltered list is left to the store's own handling.
 */
export function useInboxMembershipSync(
  workspaceId: string,
): InboxMembershipSync {
  const chatStoreApi = useContext(ChatStoreContext)
  const refresherRef = useRef<InboxMembershipRefresher | null>(null)

  useEffect(() => {
    if (!chatStoreApi) {
      return
    }
    const loadedIds = (): string[] =>
      chatStoreApi
        .getState()
        .conversations.map((conversation) => conversation.id)
    const refresher = createInboxMembershipRefresher({
      isLoaded: (conversationId) =>
        chatStoreApi
          .getState()
          .conversations.some(
            (conversation) => conversation.id === conversationId,
          ),
      loadedIds,
      // Every list reset (a filter change, a reload with the same filters)
      // gives the store a new filters object, so an answer asked before it is
      // dropped.
      listIdentity: () => chatStoreApi.getState().filters,
      isActive: () => hasMembershipFilters(chatStoreApi.getState().filters),
      // A request the server rejected (a tag or post deleted while the list is
      // open) cannot succeed later; a network error, a 5xx, a timeout (408) or
      // a rate limit (429) can.
      isRetryable: isRetryableInboxRequestError,
      fetchMembership: async (conversationIds) =>
        (
          await client.conversationsAPI.recheckConversationMembershipAuthenticatedAPI(
            {
              ...chatStoreApi.getState().filters,
              workspaceId,
              conversationIds,
            },
          )
        ).data,
      beginCheck: () => chatStoreApi.getState().beginMembershipCheck(),
      endCheck: (sentAt) => chatStoreApi.getState().endMembershipCheck(sentAt),
      apply: (checkedIds, rows, sentAt) =>
        chatStoreApi.getState().applyMembership(checkedIds, rows, sentAt),
      onGiveUp: (conversationIds, error) =>
        logger.warn(
          { err: error, conversationCount: conversationIds.length },
          "[chat-realtime] gave up re-checking filtered conversations",
        ),
    })
    refresherRef.current = refresher
    return () => {
      refresher.dispose()
      refresherRef.current = null
    }
  }, [chatStoreApi, workspaceId])

  const scheduleHeadRefresh = useChatStore(
    (state) => state.scheduleConversationHeadRefresh,
  )
  // Events the gateway could not replay (`resyncCount` bumps) may have changed
  // any row's membership, and no later event will say so: the list is read and
  // checked again, as an interval pass does. A mount starts from the current
  // count, because the list it just loaded is already newer than that resync.
  const { resyncCount } = useWorkspaceRealtimeContext()
  const handledResyncCountRef = useRef(resyncCount)
  useEffect(() => {
    if (resyncCount === handledResyncCountRef.current) {
      return
    }
    handledResyncCountRef.current = resyncCount
    const filters = chatStoreApi?.getState().filters
    if (!(filters && hasMembershipFilters(filters))) {
      return
    }
    scheduleHeadRefresh(workspaceId)
    refresherRef.current?.recheckLoaded()
  }, [resyncCount, chatStoreApi, scheduleHeadRefresh, workspaceId])

  const hasIntervalFilter = useChatStore((state) =>
    needsIntervalRefresh(state.filters),
  )
  useEffect(() => {
    if (!hasIntervalFilter) {
      return
    }
    let lastPassAt = Date.now()
    const refresh = () => {
      if (document.visibilityState !== "visible") {
        return
      }
      lastPassAt = Date.now()
      scheduleHeadRefresh(workspaceId)
      refresherRef.current?.recheckLoaded()
    }
    // Coming back to the tab only catches up when a pass is actually due.
    const refreshWhenDue = () => {
      if (Date.now() - lastPassAt >= FILTER_REFRESH_INTERVAL_MS) {
        refresh()
      }
    }
    const timer = setInterval(refresh, FILTER_REFRESH_INTERVAL_MS)
    document.addEventListener("visibilitychange", refreshWhenDue)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", refreshWhenDue)
    }
  }, [hasIntervalFilter, scheduleHeadRefresh, workspaceId])

  return useMemo<InboxMembershipSync>(
    () => ({
      notifyConversations: (conversationIds, signal) => {
        const state = chatStoreApi?.getState()
        if (!(state && filtersReactTo(state.filters, signal))) {
          return
        }
        refresherRef.current?.notify(conversationIds)
        const loaded = new Set(state.conversations.map((row) => row.id))
        if (conversationIds.some((id) => !loaded.has(id))) {
          scheduleHeadRefresh(workspaceId)
        }
      },
      notifyContactTags: (contactIds) => {
        const state = chatStoreApi?.getState()
        if (!(state && filtersReactTo(state.filters, "tag"))) {
          return
        }
        const contacts = new Set(contactIds)
        refresherRef.current?.notify(
          state.conversations.flatMap((row) =>
            contacts.has(row.contactId) ? [row.id] : [],
          ),
        )
        scheduleHeadRefresh(workspaceId)
      },
    }),
    [chatStoreApi, scheduleHeadRefresh, workspaceId],
  )
}

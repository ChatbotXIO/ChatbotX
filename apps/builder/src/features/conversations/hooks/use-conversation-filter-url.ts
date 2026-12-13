"use client"

import { useQueryStates } from "nuqs"
import { createContext, useCallback, useContext, useMemo } from "react"
import {
  conversationFilterParsers,
  type InboxUrlFilters,
  normalizeInboxUrlFilters,
  type RawConversationFilterParams,
  toConversationFilterParams,
} from "../lib/conversation-filter-url"

const CanFilterByContactInfoContext = createContext(false)

/**
 * Provides whether the member may filter by phone number (the
 * `emailAndPhone` permission) to the panes outside the conversation list that
 * edit the URL filters, such as the comment thread's header. Fails closed
 * without a provider.
 */
export const CanFilterByContactInfoProvider =
  CanFilterByContactInfoContext.Provider

export const useCanFilterByContactInfo = (): boolean =>
  useContext(CanFilterByContactInfoContext)

const HasStoreContext = createContext(false)

/**
 * Provides whether the workspace has a store (the Orders section exists only
 * then) to the panes outside the conversation list that edit the URL filters.
 * Fails closed without a provider.
 */
export const HasStoreProvider = HasStoreContext.Provider

export const useHasStore = (): boolean => useContext(HasStoreContext)

/**
 * The toolbar, Tags, Assignee and Orders filters, read from and written to the URL (nuqs):
 * the single source of truth for them. Reading always normalises, so a
 * hand-edited link yields only combinations the list accepts. A change pushes a
 * history entry, so back / forward restores the previous filters; the whole
 * next state is written at once, and what is off is removed from the URL.
 * `canFilterByContactInfo` is false for a member who may not see phone numbers: their
 * links drop `hasPhone` and `hasEmail` (see `normalizeInboxUrlFilters`); `hasStore` is false
 * in a workspace without a store: their links drop the order filters. The
 * setter takes the next filters or a function of the current ones, which reads
 * the state at the time it runs (nuqs' functional form), so an edit made while
 * a lookup was in flight is not overwritten.
 */
export function useConversationFilterUrl({
  canFilterByContactInfo,
  hasStore,
}: {
  canFilterByContactInfo: boolean
  hasStore: boolean
}) {
  const [raw, setRaw] = useQueryStates(conversationFilterParsers, {
    history: "push",
  })
  const filters = useMemo(
    () => normalizeInboxUrlFilters(raw, { canFilterByContactInfo, hasStore }),
    [raw, canFilterByContactInfo, hasStore],
  )
  const setFilters = useCallback(
    (next: InboxUrlFilters | ((current: InboxUrlFilters) => InboxUrlFilters)) =>
      setRaw((currentRaw) => {
        const normalize = (value: Partial<RawConversationFilterParams>) =>
          normalizeInboxUrlFilters(value, { canFilterByContactInfo, hasStore })
        return toConversationFilterParams(
          normalize(
            typeof next === "function" ? next(normalize(currentRaw)) : next,
          ),
        )
      }),
    [setRaw, canFilterByContactInfo, hasStore],
  )
  return [filters, setFilters] as const
}

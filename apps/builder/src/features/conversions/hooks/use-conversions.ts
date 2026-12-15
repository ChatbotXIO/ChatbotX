import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useCallback, useEffect, useRef } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import {
  isDestinationNotFound,
  isEventNotFound,
  isSearchRefused,
} from "../lib/event-errors"
import { suggestionKey } from "../lib/rule-sentence"
import type { ListConversionDestinationsInput } from "../schema/destination"
import type { ListConversionEventsInput } from "../schema/event"

export const useConversionsOverview = (
  input: {
    rangeDays?: number
    platform?: "meta" | "google" | "tiktok"
    destinationKeys?: string[]
  } = {},
) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.getOverview.queryOptions({
      input: { workspaceId, ...input },
      enabled: Boolean(workspaceId),
      placeholderData: keepPreviousData,
    }),
  )
}

/** Destinations per state for the Destinations chips (the Overview strip reads the same counts from `getOverview`, so they always match). */
export const useDestinationCounts = () => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.getDestinationCounts.queryOptions({
      input: { workspaceId },
      enabled: Boolean(workspaceId),
    }),
  )
}

export const useConversionDestinations = (
  input: ListConversionDestinationsInput,
  options: { enabled?: boolean } = {},
) => {
  const workspaceId = useWorkspaceId()
  return useInfiniteQuery(
    orpc.conversionsAPI.listDestinations.infiniteOptions({
      input: (cursor: string | undefined) => ({
        ...input,
        workspaceId,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      enabled: Boolean(workspaceId) && (options.enabled ?? true),
      placeholderData: keepPreviousData,
    }),
  )
}

const MAX_DESTINATION_RETRIES = 3
const MAX_REFUSABLE_RETRIES = 3

/**
 * One destination with its setup steps; the wizard and the drawer read it. A key
 * that names no destination is not retried (it would answer the same), and
 * `onNotFound` lets the page fall back to the plain list.
 */
export const useConversionDestination = (
  destinationKey: string | null,
  onNotFound?: () => void,
) => {
  const workspaceId = useWorkspaceId()
  const query = useQuery(
    orpc.conversionsAPI.getDestination.queryOptions({
      input: { workspaceId, destinationKey: destinationKey ?? "" },
      enabled: Boolean(workspaceId && destinationKey),
      retry: (failureCount, error) =>
        !isDestinationNotFound(error) && failureCount < MAX_DESTINATION_RETRIES,
    }),
  )
  const onNotFoundRef = useRef(onNotFound)
  onNotFoundRef.current = onNotFound
  const isNotFound = isDestinationNotFound(query.error)
  useEffect(() => {
    if (isNotFound) {
      onNotFoundRef.current?.()
    }
  }, [isNotFound])
  return query
}

/**
 * One list of events, newest first. A later page carries its range inside the
 * cursor, so `from` and `rangeDays` go with the first page only. A refused search (too broad,
 * too short) answers the same again, so it is not retried.
 */
export const useConversionEvents = (input: ListConversionEventsInput) => {
  const workspaceId = useWorkspaceId()
  return useInfiniteQuery(
    orpc.conversionsAPI.listEvents.infiniteOptions({
      input: (cursor: string | undefined) => ({
        ...input,
        from: cursor ? undefined : input.from,
        rangeDays: cursor ? undefined : input.rangeDays,
        workspaceId,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      enabled: Boolean(workspaceId),
      placeholderData: keepPreviousData,
      retry: (failureCount, error) =>
        !isSearchRefused(error) && failureCount < MAX_REFUSABLE_RETRIES,
    }),
  )
}

/**
 * One event for its drawer. An id that names no event is not retried, and
 * `onNotFound` lets the page fall back to the plain list.
 */
export const useConversionEvent = (
  eventId: string | null,
  onNotFound?: () => void,
) => {
  const workspaceId = useWorkspaceId()
  const query = useQuery(
    orpc.conversionsAPI.getEvent.queryOptions({
      input: { workspaceId, id: eventId ?? "" },
      enabled: Boolean(workspaceId && eventId),
      retry: (failureCount, error) =>
        !isEventNotFound(error) && failureCount < MAX_REFUSABLE_RETRIES,
    }),
  )
  const onNotFoundRef = useRef(onNotFound)
  onNotFoundRef.current = onNotFound
  const isNotFound = isEventNotFound(query.error)
  useEffect(() => {
    if (isNotFound) {
      onNotFoundRef.current?.()
    }
  }, [isNotFound])
  return query
}

/**
 * The destination a chat customer's event would go through (their latest
 * conversation). A customer who never chatted answers 404 for good, so it is
 * not retried.
 */
export const useContactDestination = (contactId: string | null) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.getContactDestination.queryOptions({
      input: { workspaceId, contactId: contactId ?? "" },
      enabled: Boolean(workspaceId && contactId),
      retry: false,
    }),
  )
}

/** A customer's latest orders, for the order picker of the Send event dialog. */
export const useContactOrders = (contactId: string | null) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.listContactOrders.queryOptions({
      input: { workspaceId, contactId: contactId ?? "" },
      enabled: Boolean(workspaceId && contactId),
    }),
  )
}

export const useDestinationRuleSuggestions = (
  destinationKey: string | null,
  enabled: boolean,
) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.suggestRules.queryOptions({
      input: { workspaceId, destinationKey: destinationKey ?? "" },
      enabled: Boolean(workspaceId && destinationKey && enabled),
    }),
  )
}

const NO_SUGGESTED_RULES: never[] = []

/**
 * The rules some of these destinations lack that the workspace's other
 * destinations use: one deduplicated list across every destination whose
 * suggestions loaded (suggestions leave out what a destination already has).
 */
export const useBulkRuleSuggestions = (destinationKeys: string[]) => {
  const workspaceId = useWorkspaceId()
  const { data } = useQuery({
    ...orpc.conversionsAPI.suggestRulesForDestinations.queryOptions({
      input: { workspaceId, destinationKeys },
      enabled: Boolean(workspaceId) && destinationKeys.length > 0,
    }),
    select: ({ data: perDestination }) => {
      const rules = new Map<
        string,
        NonNullable<(typeof perDestination)[number]["suggestions"]>[number]
      >()
      for (const { suggestions } of perDestination) {
        for (const suggestion of suggestions ?? []) {
          if (suggestion.origin === "workspace") {
            rules.set(suggestionKey(suggestion), suggestion)
          }
        }
      }
      return [...rules.values()]
    },
  })
  return { rules: data ?? NO_SUGGESTED_RULES }
}

export const useConversionRules = () => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.listRules.queryOptions({
      input: { workspaceId },
      enabled: Boolean(workspaceId),
    }),
  )
}

/** Call after every connect, disconnect, test-mode change, rule or dataset write, so each reader refetches. */
export const useInvalidateConversions = () => {
  const queryClient = useQueryClient()
  // Stable across renders: callers list it as an effect dependency.
  return useCallback(
    () =>
      queryClient.invalidateQueries({ queryKey: orpc.conversionsAPI.key() }),
    [queryClient],
  )
}

/**
 * After a rule is created, changed, switched or deleted: only what shows rules
 * reloads (the list, its 30-day figures, the suggestions for a destination and
 * the destinations, whose setup counts their rules), not Overview or Events.
 */
export const useInvalidateRules = () => {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      Promise.all(
        [
          orpc.conversionsAPI.listRules.key(),
          orpc.conversionsAPI.listRuleStats.key(),
          orpc.conversionsAPI.suggestRules.key(),
          orpc.conversionsAPI.suggestRulesForDestinations.key(),
          orpc.conversionsAPI.getRuleTriggerLabels.key(),
          orpc.conversionsAPI.listDestinations.key(),
          orpc.conversionsAPI.getDestination.key(),
          orpc.conversionsAPI.getDestinationCounts.key(),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
    [queryClient],
  )
}

/** After an import starts or stops: the import lists and the one being read; Overview and Events catch up as its events arrive. */
export const useInvalidateImports = () => {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      Promise.all(
        [
          orpc.conversionsAPI.listImports.key(),
          orpc.conversionsAPI.getImport.key(),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
    [queryClient],
  )
}

/** After the order de-dup setting changed: only the setting reloads (it decides what is sent from then on, not what was). */
export const useInvalidateSettings = () => {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: orpc.conversionsAPI.getSettings.key(),
      }),
    [queryClient],
  )
}

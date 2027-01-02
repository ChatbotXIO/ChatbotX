"use client"

import { channelTypes } from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  MessagesSquareIcon,
  TriangleAlertIcon,
  UserPlusIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { type GridComponents, Virtuoso } from "react-virtuoso"
import { toast } from "sonner"
import { useDebouncedCallback } from "use-debounce"
import {
  selectHasNextConversationPage,
  selectListedConversationCount,
  selectVisibleConversations,
} from "../chat/store/chat-store"
import { useChatStore } from "../chat/store/chat-store-provider"
import { CreateContactDialog } from "../contacts/create-contact-dialog"
import { useContactAssigneeOptions } from "../users/provider/user-hook"
import { ConversationFilterToolbar } from "./components/filters/conversation-filter-toolbar"
import { HandledByFilter } from "./components/filters/handled-by-filter"
import { ConversationFilter } from "./conversation-filter"
import ConversationItem from "./conversation-item"
import { useConversationFilterUrl } from "./hooks/use-conversation-filter-url"
import { useConversationIdParam } from "./hooks/use-conversation-id-param"
import {
  type AdvancedConversationFilters,
  advancedFiltersOf,
  buildConversationFilters,
  compactAdvancedFilters,
  conversationFiltersKey,
  countAdvancedConditions,
  countAssigneeConditions,
  countInboxConditions,
  countOrderConditions,
} from "./lib/conversation-filter-url"
import type { InboxListLoadFailure } from "./lib/inbox-request-error"

/** Wait after typing in the search box or the Advanced popover before the list reloads. */
const ADVANCED_FILTER_DEBOUNCE_MS = 300

/** What the Advanced popover and the search box hold when nothing is chosen. */
const ADVANCED_FORM_DEFAULTS: AdvancedConversationFilters = {
  keyword: "",
  channel: channelTypes.enum.omnichannel,
  tags: [],
  contactFilter: {
    operator: "and",
    conditions: [],
  },
}

export default function ConversationList({
  canViewEmailAndPhone = true,
  hasStore = false,
  workspaceId,
}: {
  canViewEmailAndPhone?: boolean
  /** Whether the workspace sells anything; the funnel offers order filters only then. */
  hasStore?: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const conversationIdParam = useConversationIdParam()
  const {
    conversations: loadedConversations,
    loadMoreConversations,
    filters,
    setFilters,
    nextCursorConversation,
    isLoadingConversation,
    conversationListFailure: loadFailure,
    setActiveConversationId,
    refreshLoadedReview,
    initActiveConversationFromUrl,
    isFirstLoadConversation,
  } = useChatStore((state) => state)
  // The conversation a filter change kept open is not a match: it counts for
  // neither the empty state nor the toolbar's "showing N".
  const listedCount = useChatStore(selectListedConversationCount)
  const retainedConversationId = useChatStore(
    (state) => state.retainedConversationId,
  )
  const isRetainedCarried = useChatStore(
    (state) => state.isRetainedConversationCarried,
  )
  // The open conversation a filter change carried in is in the store for the
  // thread pane but is not a row: the list renders, counts and walks only what
  // the server returned (or a listed row that stopped matching once opened).
  const conversations = useMemo(
    () =>
      selectVisibleConversations(loadedConversations, {
        retainedConversationId,
        isRetainedConversationCarried: isRetainedCarried,
      }),
    [loadedConversations, retainedConversationId, isRetainedCarried],
  )

  const contactAssigneeOptions = useContactAssigneeOptions({
    autoGroup: false,
  })
  const assigneeOptionNameByValue = useMemo(
    () =>
      new Map(
        contactAssigneeOptions.map((option) => [option.value, option.label]),
      ),
    [contactAssigneeOptions],
  )

  const hasNextPage = selectHasNextConversationPage({
    isFirstLoadConversation,
    nextCursorConversation,
  })

  // A failed page is the store's to report (`conversationListFailure`): it is
  // set in the update that releases the loading flag and cleared by every list
  // reset, including the reloads Complete / Reopen / Block / Unblock start
  // without this component. A failed first page is shown by the list's own
  // error state (it is empty), so it raises no toast on top of it.
  const requestPage = (onFailure?: () => void) => {
    loadMoreConversations(workspaceId).catch(() => onFailure?.())
  }
  const loadFirstPage = () => requestPage()

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on mount and is skipped entirely when the server seed already loaded the first page (isFirstLoadConversation === false)
  useEffect(() => {
    if (isFirstLoadConversation) {
      loadFirstPage()
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: run once on mount to resolve deep-linked conversation
  useEffect(() => {
    initActiveConversationFromUrl(workspaceId)
  }, [])

  // Asks for the next page, through the store's guarded loader (one request at
  // a time, nothing once the cursor is exhausted). A failed page is kept in the
  // store's `conversationListFailure`, which stops the effect below from asking
  // again; only a scroll, a retry or a filter change tries once more.
  const loadMoreItems = () => {
    if (!isLoadingConversation && hasNextPage) {
      requestPage(() => toast.error(t("messages.errorLoadingData")))
    }
  }

  // Virtuoso reports the end of the list only when the visible range or the row
  // count changes. A list that is short (rows removed by a membership answer,
  // or a cursor a head refresh adopted for a one-page list) cannot be scrolled,
  // so the effect asks for its next page itself, and a list with no listed row
  // has no Virtuoso at all to ask.
  // The remembered index belongs to one list: every reset gives the store a new
  // `filters` object (a same-filter reload too, which a first-load flag alone
  // would not tell apart from a page arriving), and the new list reports its
  // own range.
  const lastVisibleIndexRef = useRef(-1)
  const indexedFiltersRef = useRef(filters)
  if (indexedFiltersRef.current !== filters) {
    indexedFiltersRef.current = filters
    lastVisibleIndexRef.current = -1
  }
  const isEndInView = lastVisibleIndexRef.current >= conversations.length - 5
  const shouldFillList =
    !(isFirstLoadConversation || isLoadingConversation) &&
    nextCursorConversation !== null &&
    loadFailure === null &&
    (listedCount === 0 || isEndInView)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the decision matters; loadMoreItems is re-created every render
  useEffect(() => {
    if (shouldFillList) {
      loadMoreItems()
    }
  }, [shouldFillList])

  // The URL holds the toolbar, Tags, Assignee and Orders filters; the form holds the funnel's
  // ones. Together they are the one request the store loads: URL (or form)
  // -> `requestedFilters` -> store filters -> list request. Nothing else
  // keeps a copy of them.
  const [urlFilters, setUrlFilters] = useConversationFilterUrl({
    canFilterByContactInfo: canViewEmailAndPhone,
    hasStore,
  })
  // A remount (mobile: opening a thread unmounts this pane) starts from what
  // the store already loads, so it asks for the same request and reloads nothing.
  const [advancedFilters, setAdvancedFilters] =
    useState<AdvancedConversationFilters>(() =>
      advancedFiltersOf(filters, urlFilters),
    )
  const requestedFilters = useMemo(
    () => buildConversationFilters(advancedFilters, urlFilters),
    [advancedFilters, urlFilters],
  )
  const requestedKey = conversationFiltersKey(requestedFilters)

  // The store swaps filters, rows and cursor in one update and aborts what was
  // in flight, so a scroll in between never pairs the old cursor with the new
  // filters. The open conversation stays open.
  const reloadWith = (next: typeof requestedFilters) => {
    setFilters(next)
    loadFirstPage()
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads only when the requested filters change; the store's own filters are what is compared against
  useEffect(() => {
    if (requestedKey !== conversationFiltersKey(filters)) {
      reloadWith(requestedFilters)
    }
  }, [requestedKey])

  const applyAdvancedFilters = useDebouncedCallback(
    (values: AdvancedConversationFilters) =>
      setAdvancedFilters(compactAdvancedFilters(values)),
    ADVANCED_FILTER_DEBOUNCE_MS,
  )

  const form = useForm<AdvancedConversationFilters>({
    defaultValues: { ...ADVANCED_FORM_DEFAULTS, ...advancedFilters },
  })
  // The funnel's fields as the form holds them now: what "All conversations"
  // is lit from and what the funnel's badge counts, computed here once (the
  // keyword is the search box, which "All conversations" keeps).
  const [channel, tags, contactFilter] = useWatch({
    control: form.control,
    name: ["channel", "tags", "contactFilter"],
  })
  const advanced = compactAdvancedFilters({ channel, tags, contactFilter })
  const advancedConditionCount = countAdvancedConditions(advanced)
  const hasAdvancedFilters = advancedConditionCount > 0
  const funnelConditionCount =
    advancedConditionCount +
    countInboxConditions(urlFilters) +
    countAssigneeConditions(urlFilters) +
    countOrderConditions(urlFilters) +
    (urlFilters.intelligenceOutcomes?.length ?? 0) +
    (urlFilters.intelligencePriorities?.length ?? 0)

  useEffect(() => {
    const subscription = form.watch((values) => {
      applyAdvancedFilters(values as AdvancedConversationFilters)
    })
    return () => subscription.unsubscribe()
  }, [form, applyAdvancedFilters])

  // Puts values in the form and loads them now, skipping the typing debounce.
  const applyFormNow = (values: AdvancedConversationFilters) => {
    form.reset(values)
    applyAdvancedFilters.cancel()
    setAdvancedFilters(compactAdvancedFilters(values))
  }

  // "All conversations" clears every filter: the URL's, the Advanced ones, but
  // not what is typed in the search box.
  const clearAllFilters = () => {
    setUrlFilters({})
    applyFormNow({
      ...ADVANCED_FORM_DEFAULTS,
      keyword: form.getValues("keyword"),
    })
  }

  // A channel asked from outside the list (the page strip's filter shortcut),
  // also one asked while this pane was unmounted (mobile).
  const requestedFunnelChannel = useChatStore(
    (state) => state.requestedFunnelChannel,
  )
  const requestFunnelChannel = useChatStore(
    (state) => state.requestFunnelChannel,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: applies each request once, when it arrives
  useEffect(() => {
    if (!requestedFunnelChannel) {
      return
    }
    applyFormNow({ ...form.getValues(), channel: requestedFunnelChannel })
    requestFunnelChannel(null)
  }, [requestedFunnelChannel])

  const renderConversation = (item: (typeof conversations)[number]) => (
    <ConversationItem
      assigneeOptionNameByValue={assigneeOptionNameByValue}
      canViewEmailAndPhone={canViewEmailAndPhone}
      conversation={item}
      key={item.id}
      onSelect={() => {
        // A declined switch (the draft would be lost) leaves the URL as it is:
        // the confirm dialog finishes it.
        if (setActiveConversationId(item.id)) {
          conversationIdParam.set(item.id.toString())
          refreshLoadedReview(workspaceId, item.id)
        }
      }}
    />
  )

  // Terminal only when no page is left to try: a cursor means the next page is
  // being fetched (or failed, which the empty state then reports with a retry).
  const isEmpty =
    listedCount === 0 &&
    !isLoadingConversation &&
    !isFirstLoadConversation &&
    (nextCursorConversation === null || loadFailure !== null)

  return (
    <Form {...form}>
      <form className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="mb-2 flex shrink-0 items-center gap-1">
          {/* Enter does not submit. */}
          <InputField
            aria-label={t("actions.search")}
            // Same height as the `size="sm"` buttons beside it.
            className="h-8"
            formItemClassName="min-w-0 flex-1"
            name="keyword"
            placeholder={t("actions.search")}
            {...{
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                }
              },
            }}
          />

          <HandledByFilter filters={urlFilters} onChange={setUrlFilters} />

          <CreateContactDialog
            canViewEmailAndPhone={canViewEmailAndPhone}
            trigger={
              <Button className="px-2" size="sm" variant="outline">
                <UserPlusIcon />
              </Button>
            }
            workspaceId={workspaceId}
          />

          <ConversationFilter
            canViewEmailAndPhone={canViewEmailAndPhone}
            conditionCount={funnelConditionCount}
            filters={urlFilters}
            hasStore={hasStore}
            onChange={setUrlFilters}
          />
        </div>

        <ConversationFilterToolbar
          canFilterByContactInfo={canViewEmailAndPhone}
          channel={advancedFilters.channel}
          filters={urlFilters}
          hasAdvancedFilters={hasAdvancedFilters}
          loadedCount={listedCount}
          onChange={setUrlFilters}
          onClearAll={clearAllFilters}
        />

        {/* `min-h-0` for the same reason as the message list: Virtuoso's
            scroller is `height: 100%` and would otherwise floor this item at
            the full list height. */}
        <div className="min-h-0 flex-1">
          {isEmpty ? (
            // A listed row the member opened (and that stopped matching) stays
            // reachable above the empty state; it is not a match.
            <div className="flex h-full flex-col gap-1 overflow-y-auto">
              {conversations.map(renderConversation)}
              <ConversationListEmpty
                failure={loadFailure}
                isReviewList={urlFilters.kind === "review"}
                onClearFilters={clearAllFilters}
                onRetry={() => reloadWith(requestedFilters)}
              />
            </div>
          ) : (
            <Virtuoso
              components={{
                List: ConversationListList,
                Footer: ConversationListFooter,
              }}
              computeItemKey={(_, item) => item.id}
              context={{
                // The empty branch above owns the failure of a list with no
                // listed row, so the two never show it together.
                failure: listedCount === 0 ? null : loadFailure,
                onClearFilters: clearAllFilters,
                // Without a cursor the failed request was the first page
                // (a row came from a URL lookup): reload it, not "the next".
                onRetry:
                  nextCursorConversation === null
                    ? () => reloadWith(requestedFilters)
                    : loadMoreItems,
              }}
              data={conversations}
              itemContent={(_, item) => renderConversation(item)}
              rangeChanged={({ endIndex }) => {
                lastVisibleIndexRef.current = endIndex
                if (endIndex >= conversations.length - 5) {
                  loadMoreItems()
                }
              }}
            />
          )}
        </div>
      </form>
    </Form>
  )
}

/** What a failed load says, or null when nothing failed. */
function useFailureMessage(
  failure: InboxListLoadFailure | null,
): string | null {
  const t = useTranslations()
  if (!failure) {
    return null
  }
  if (failure.isRetryable) {
    return t("messages.errorLoadingData")
  }
  return failure.filterLabelKey
    ? t("inboxFilters.invalidFilter", { filter: t(failure.filterLabelKey) })
    : t("inboxFilters.invalid")
}

/**
 * Nothing matched, or the list could not be loaded. A failure that can pass
 * (network, 5xx, timeout, rate limit) offers a retry; one the server rejected
 * for these very filters (an id that no longer exists) names the filter and
 * offers to clear them, since a retry could never succeed.
 */
function ConversationListEmpty({
  failure,
  isReviewList,
  onClearFilters,
  onRetry,
}: {
  failure: InboxListLoadFailure | null
  /** The Reviews item is on: an empty list says where reviews come from, never "no reviews". */
  isReviewList: boolean
  onClearFilters: () => void
  onRetry: () => void
}) {
  const t = useTranslations()
  const hasLoadFailed = failure !== null
  const Icon = hasLoadFailed ? TriangleAlertIcon : MessagesSquareIcon
  const failureMessage = useFailureMessage(failure)
  const message =
    failureMessage ??
    (isReviewList ? t("reviews.empty") : t("inboxFilters.empty"))
  return (
    <div
      className="flex flex-col items-center gap-3 px-6 py-16 text-center"
      role={hasLoadFailed ? "alert" : "status"}
    >
      <div className="flex size-12 items-center justify-center rounded-full bg-muted">
        <Icon aria-hidden className="size-5 text-muted-foreground" />
      </div>
      <p className="font-medium text-sm">{message}</p>
      {failure && (
        <Button
          onClick={failure.isRetryable ? onRetry : onClearFilters}
          size="sm"
          type="button"
          variant="outline"
        >
          {failure.isRetryable
            ? t("actions.retry")
            : t("inboxFilters.clearFilters")}
        </Button>
      )}
    </div>
  )
}

interface ConversationListFooterContext {
  /** The failed page of a list that has listed rows. */
  failure: InboxListLoadFailure | null
  onClearFilters: () => void
  onRetry: () => void
}

const ConversationListFooter: GridComponents<ConversationListFooterContext>["Footer"] =
  ({ context }) => {
    const t = useTranslations()
    const { isLoadingConversation } = useChatStore((state) => state)
    const failureMessage = useFailureMessage(context.failure)

    // A list too short to scroll never reports a new range, so without this the
    // failed page could not be asked for again.
    if (!isLoadingConversation && context.failure && failureMessage) {
      return (
        <div
          className="flex flex-col items-center gap-2 px-3 py-4 text-center"
          role="alert"
        >
          <p className="text-sm">{failureMessage}</p>
          <Button
            onClick={
              context.failure.isRetryable
                ? context.onRetry
                : context.onClearFilters
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {context.failure.isRetryable
              ? t("actions.retry")
              : t("inboxFilters.clearFilters")}
          </Button>
        </div>
      )
    }

    return isLoadingConversation ? (
      <div className="flex items-center space-x-2 px-3 py-2">
        <Skeleton className="h-12 w-12 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-full" />
        </div>
      </div>
    ) : null
  }

const ConversationListList: GridComponents["List"] = ({
  children,
  ...props
}) => (
  <div {...props} className="virtuoso-item-list flex flex-col gap-1">
    {children}
  </div>
)

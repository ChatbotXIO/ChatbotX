import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { InboxListLoadFailure } from "@/features/conversations/lib/inbox-request-error"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

type VirtuosoCapturedProps = {
  components?: {
    Footer?: (props: { context: unknown }) => React.ReactNode
  }
  context?: unknown
  computeItemKey?: (index: number, item: { id: string }) => string
  data: { id: string }[]
  itemContent?: (index: number, item: { id: string }) => React.ReactNode
  rangeChanged?: (range: { endIndex: number; startIndex: number }) => void
}

const capturedProps: { current: VirtuosoCapturedProps | null } = {
  current: null,
}

// The Needs Attention chip has its own tests; it needs a QueryClient.
vi.mock(
  "@/features/conversation-intelligence/components/needs-attention-chip",
  () => ({
    NeedsAttentionChip: () => null,
  }),
)
vi.mock("react-virtuoso", () => ({
  Virtuoso: (props: VirtuosoCapturedProps) => {
    capturedProps.current = props
    const Footer = props.components?.Footer
    return (
      <div data-testid="virtuoso">
        {Footer && <Footer context={props.context} />}
      </div>
    )
  },
}))

vi.mock("@/features/conversations/conversation-item", () => ({
  default: ({ onSelect }: { onSelect: () => void }) => (
    <button onClick={onSelect} type="button">
      conversation
    </button>
  ),
}))

vi.mock("@/features/conversations/conversation-filter", () => ({
  ConversationFilter: () => <div />,
}))

vi.mock("@/features/contacts/create-contact-dialog", () => ({
  CreateContactDialog: () => <div />,
}))

vi.mock("@/features/users/provider/user-hook", () => ({
  useContactAssigneeOptions: () => [],
}))

const storeState = {
  conversations: [{ id: "conv-2" }, { id: "conv-1" }] as { id: string }[],
  loadMoreConversations: vi.fn().mockResolvedValue(undefined),
  // What the inbox page seeds for a plain URL: the Tasks item unset asks for all.
  filters: { resolution: "all" } as Record<string, unknown>,
  setFilters: vi.fn(),
  resetState: vi.fn(),
  retainedConversationId: null as string | null,
  isRetainedConversationCarried: false,
  nextCursorConversation: null as string | null,
  isFirstLoadConversation: true,
  isLoadingConversation: false,
  conversationListFailure: null as InboxListLoadFailure | null,
  setActiveConversationId: vi.fn(() => true),
  refreshLoadedReview: vi.fn(),
  prependConversation: vi.fn(),
  initActiveConversationFromUrl: vi.fn().mockResolvedValue(undefined),
  requestedFunnelChannel: null as string | null,
  requestFunnelChannel: vi.fn(),
}
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}))

const conversationIdParamMock = { set: vi.fn(), clear: vi.fn() }
vi.mock("@/features/conversations/hooks/use-conversation-id-param", () => ({
  useConversationIdParam: () => conversationIdParamMock,
}))

const { default: ConversationList } = await import(
  "@/features/conversations/conversation-list"
)

describe("ConversationList", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    storeState.isFirstLoadConversation = true
    storeState.conversations = [{ id: "conv-2" }, { id: "conv-1" }]
    storeState.retainedConversationId = null
    storeState.isRetainedConversationCarried = false
    storeState.nextCursorConversation = null
    storeState.isLoadingConversation = false
    storeState.conversationListFailure = null
    storeState.filters = { resolution: "all" }
    storeState.requestedFunnelChannel = null
    storeState.loadMoreConversations.mockResolvedValue(undefined)
    capturedProps.current = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  // The list reads its filters from the URL, so it needs a nuqs adapter.
  const renderList = (searchParams = "") =>
    act(() => {
      root.render(
        <NuqsTestingAdapter searchParams={searchParams}>
          <ConversationList workspaceId="ws-1" />
        </NuqsTestingAdapter>,
      )
    })

  const retryableFailure: InboxListLoadFailure = {
    isRetryable: true,
    filterLabelKey: null,
  }

  // The store records a failed page in the same update that releases its
  // loading flag, then the request rejects.
  const failNextRequestInStore = () =>
    storeState.loadMoreConversations.mockImplementationOnce(() => {
      storeState.conversationListFailure = retryableFailure
      return Promise.reject(new Error("boom"))
    })

  const settle = () =>
    act(async () => {
      await Promise.resolve()
    })

  const buttonWithText = (text: string): HTMLButtonElement => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === text,
    )
    if (!button) {
      throw new Error(`no button "${text}"`)
    }
    return button
  }

  test("passes a stable computeItemKey keyed by conversation id to Virtuoso", () => {
    renderList()

    expect(capturedProps.current?.computeItemKey).toBeInstanceOf(Function)
    const item = { id: "conv-42" }
    expect(capturedProps.current?.computeItemKey?.(0, item)).toBe("conv-42")
  })

  test("loads the first conversation page once when the server did not seed it", () => {
    renderList()

    expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
  })

  test("a remount keeps the store's Advanced filters and reloads nothing", () => {
    storeState.isFirstLoadConversation = false
    storeState.filters = {
      channel: "messenger",
      status: ["open"],
      keyword: "refund",
      contactFilter: {
        operator: "and",
        conditions: [{ field: "firstName", operator: "equals", value: "A" }],
      },
      resolution: "all",
    }

    renderList()

    expect(storeState.setFilters).not.toHaveBeenCalled()
    expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
    const search = container.querySelector<HTMLInputElement>(
      'input[name="keyword"]',
    )
    expect(search?.value).toBe("refund")
  })

  test("a channel asked from outside the list replaces the funnel's channel and is cleared", () => {
    storeState.isFirstLoadConversation = false
    storeState.filters = { channel: "zalo", resolution: "all" }
    storeState.requestedFunnelChannel = "omnichannel"

    renderList()

    // Every channel is no channel restriction: the list reloads without one.
    expect(storeState.setFilters).toHaveBeenCalledTimes(1)
    expect(storeState.setFilters.mock.calls[0]?.[0]?.channel).toBeUndefined()
    expect(storeState.requestFunnelChannel).toHaveBeenCalledWith(null)
  })

  test("skips the mount load when the server already seeded the first page", () => {
    storeState.isFirstLoadConversation = false

    renderList()

    expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
  })

  test("selects the clicked conversation without reordering the list", () => {
    renderList()

    const selected = storeState.conversations[1]
    const item = capturedProps.current?.itemContent?.(
      1,
      selected,
    ) as ReactElement<{
      onSelect: () => void
    }>
    act(() => {
      item.props.onSelect()
    })

    expect(conversationIdParamMock.set).toHaveBeenCalledWith(selected.id)
    expect(storeState.setActiveConversationId).toHaveBeenCalledWith(selected.id)
    expect(storeState.refreshLoadedReview).toHaveBeenCalledWith(
      expect.any(String),
      selected.id,
    )
    expect(storeState.prependConversation).not.toHaveBeenCalled()
    expect(storeState.conversations.map(({ id }) => id)).toEqual([
      "conv-2",
      "conv-1",
    ])
  })

  test("a switch held by the leave confirm keeps the URL", () => {
    storeState.setActiveConversationId.mockReturnValueOnce(false)
    renderList()

    const selected = storeState.conversations[1]
    const item = capturedProps.current?.itemContent?.(
      1,
      selected,
    ) as ReactElement<{
      onSelect: () => void
    }>
    act(() => {
      item.props.onSelect()
    })

    expect(storeState.setActiveConversationId).toHaveBeenCalledWith(selected.id)
    expect(conversationIdParamMock.set).not.toHaveBeenCalled()
    expect(storeState.refreshLoadedReview).not.toHaveBeenCalled()
  })

  describe("the open conversation in a filtered list", () => {
    beforeEach(() => {
      storeState.isFirstLoadConversation = false
      storeState.conversations = [{ id: "open" }, { id: "a" }, { id: "b" }]
      storeState.retainedConversationId = "open"
    })

    test("a carried row (the list never returned it) is not handed to the list", () => {
      storeState.isRetainedConversationCarried = true

      renderList()

      expect(capturedProps.current?.data.map(({ id }) => id)).toEqual([
        "a",
        "b",
      ])
    })

    test("a listed row that stopped matching once opened stays where it is", () => {
      storeState.isRetainedConversationCarried = false

      renderList()

      expect(capturedProps.current?.data.map(({ id }) => id)).toEqual([
        "open",
        "a",
        "b",
      ])
    })

    test("a carried row renders no row at all when it is the only one held", () => {
      storeState.conversations = [{ id: "open" }]
      storeState.isRetainedConversationCarried = true

      renderList()

      expect(capturedProps.current).toBeNull()
      expect(
        Array.from(container.querySelectorAll("button")).filter(
          (button) => button.textContent === "conversation",
        ),
      ).toHaveLength(0)
    })

    test("the end of the list is judged on the rendered rows only", () => {
      // 10 rendered rows + the carried one: index 5 is within 5 of the
      // rendered end, but not of the stored array's.
      storeState.conversations = [
        { id: "open" },
        ...Array.from({ length: 10 }, (_, i) => ({ id: `c${i}` })),
      ]
      storeState.isRetainedConversationCarried = true
      storeState.nextCursorConversation = "cursor-1"
      renderList()
      storeState.loadMoreConversations.mockClear()

      act(() =>
        capturedProps.current?.rangeChanged?.({ startIndex: 0, endIndex: 5 }),
      )

      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
    })
  })

  describe("a list with no listed row", () => {
    beforeEach(() => {
      storeState.isFirstLoadConversation = false
      storeState.conversations = []
    })

    test("asks for the next page and shows no empty state while a cursor remains", () => {
      storeState.nextCursorConversation = "cursor-1"

      renderList()

      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
      expect(container.textContent).not.toContain("inboxFilters.empty")
    })

    test("shows the empty state, and asks for nothing, once the cursor is exhausted", () => {
      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
      expect(container.textContent).toContain("inboxFilters.empty")
    })

    test("the Reviews item says where reviews come from, never that there are none", () => {
      renderList("?kind=review&recommendation=negative")

      expect(container.textContent).toContain("reviews.empty")
      expect(container.textContent).not.toContain("inboxFilters.empty")
    })

    test("the other kinds keep the plain empty state", () => {
      renderList("?kind=comment")

      expect(container.textContent).toContain("inboxFilters.empty")
      expect(container.textContent).not.toContain("reviews.empty")
    })

    test("a failed load of the review list shows the failure, not the Reviews text", () => {
      storeState.conversationListFailure = retryableFailure

      renderList("?kind=review")

      expect(container.textContent).toContain("messages.errorLoadingData")
      expect(container.textContent).not.toContain("reviews.empty")
    })

    test("asks for the next page when only the carried row is held", () => {
      storeState.conversations = [{ id: "kept" }]
      storeState.retainedConversationId = "kept"
      storeState.isRetainedConversationCarried = true
      storeState.nextCursorConversation = "cursor-1"

      renderList()

      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
      expect(container.textContent).not.toContain("inboxFilters.empty")
    })

    test("shows the empty state for only the carried row once the cursor is exhausted", () => {
      storeState.conversations = [{ id: "kept" }]
      storeState.retainedConversationId = "kept"
      storeState.isRetainedConversationCarried = true

      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
      expect(container.textContent).toContain("inboxFilters.empty")
    })

    test("asks for nothing while a page request is running", () => {
      storeState.nextCursorConversation = "cursor-1"
      storeState.isLoadingConversation = true

      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
    })

    test("does not ask again while the store holds a failure", () => {
      storeState.nextCursorConversation = "cursor-1"
      storeState.conversationListFailure = retryableFailure

      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain("inboxFilters.empty")
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
    })

    test("shows the failure of a reload the list did not start, not the empty state", () => {
      storeState.isFirstLoadConversation = false
      storeState.nextCursorConversation = null
      storeState.conversationListFailure = retryableFailure

      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain("inboxFilters.empty")
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
      expect(buttonWithText("actions.retry")).toBeDefined()
    })

    test("shows the empty state, not the old error, when a reload outside the list finds no row", async () => {
      storeState.nextCursorConversation = "cursor-1"
      failNextRequestInStore()
      renderList()
      await settle()
      renderList()
      expect(container.querySelector('[role="alert"]')).not.toBeNull()

      // Complete task / Reopen / Block / Unblock: the store resets the list and
      // loads its first page without the component.
      storeState.conversationListFailure = null
      storeState.nextCursorConversation = null
      renderList()

      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(container.textContent).toContain("inboxFilters.empty")
    })

    test("retries the first page from the error state", async () => {
      storeState.nextCursorConversation = "cursor-1"
      failNextRequestInStore()
      renderList()
      await settle()
      renderList()

      act(() => buttonWithText("actions.retry").click())

      expect(storeState.setFilters).toHaveBeenCalledTimes(1)
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(2)
    })
  })

  describe("a list with listed rows and a stored failure", () => {
    beforeEach(() => {
      storeState.isFirstLoadConversation = false
      storeState.conversationListFailure = retryableFailure
    })

    test("without a cursor, shows the failure in the footer and retries the first page", () => {
      storeState.conversations = [{ id: "from-url" }]

      renderList()

      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
      expect(capturedProps.current).not.toBeNull()
      act(() => buttonWithText("actions.retry").click())

      expect(storeState.setFilters).toHaveBeenCalledTimes(1)
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
    })

    test("with a cursor, the retry asks for the next page", () => {
      storeState.conversations = [{ id: "c1" }]
      storeState.nextCursorConversation = "cursor-1"

      renderList()
      act(() => buttonWithText("actions.retry").click())

      expect(storeState.setFilters).not.toHaveBeenCalled()
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
    })

    test("only the carried row is held: the empty branch alone shows the failure", () => {
      storeState.conversations = [{ id: "kept" }]
      storeState.retainedConversationId = "kept"
      storeState.isRetainedConversationCarried = true

      renderList()

      expect(capturedProps.current).toBeNull()
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
    })
  })

  describe("a short list in front of a next cursor", () => {
    beforeEach(() => {
      storeState.isFirstLoadConversation = false
      storeState.nextCursorConversation = "cursor-1"
    })

    test("asks for the next page when the end that was in view gets a cursor", () => {
      storeState.conversations = Array.from({ length: 20 }, (_, i) => ({
        id: `c${i}`,
      }))
      storeState.nextCursorConversation = null
      renderList()
      act(() =>
        capturedProps.current?.rangeChanged?.({ startIndex: 10, endIndex: 19 }),
      )
      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()

      storeState.nextCursorConversation = "cursor-1"
      renderList()

      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
    })

    test("does not ask once the viewport has moved away from the end", () => {
      storeState.conversations = Array.from({ length: 20 }, (_, i) => ({
        id: `c${i}`,
      }))
      storeState.nextCursorConversation = null
      renderList()
      act(() =>
        capturedProps.current?.rangeChanged?.({ startIndex: 10, endIndex: 19 }),
      )
      act(() =>
        capturedProps.current?.rangeChanged?.({ startIndex: 0, endIndex: 8 }),
      )

      storeState.nextCursorConversation = "cursor-1"
      renderList()

      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()
    })

    test("forgets the remembered end of the previous list after a reset", () => {
      const rows = (count: number) =>
        Array.from({ length: count }, (_, i) => ({ id: `c${i}` }))
      storeState.conversations = rows(120)
      storeState.nextCursorConversation = null
      renderList()
      act(() =>
        capturedProps.current?.rangeChanged?.({
          startIndex: 100,
          endIndex: 119,
        }),
      )

      // The reset: new filters object, no rows, then the first page arrives.
      storeState.filters = {}
      storeState.conversations = []
      storeState.isFirstLoadConversation = true
      renderList()
      storeState.conversations = rows(20)
      storeState.nextCursorConversation = "cursor-1"
      storeState.isFirstLoadConversation = false
      renderList()
      expect(storeState.loadMoreConversations).not.toHaveBeenCalled()

      act(() =>
        capturedProps.current?.rangeChanged?.({ startIndex: 5, endIndex: 19 }),
      )
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
    })

    test("offers a retry for a failed page of a list that cannot scroll, and a success removes it", async () => {
      failNextRequestInStore()
      renderList()
      await settle()
      renderList()
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[role="alert"]')).not.toBeNull()

      // The next page succeeds and leaves another cursor, so only the cleared
      // failure can take the alert away.
      storeState.loadMoreConversations.mockImplementationOnce(() => {
        storeState.conversationListFailure = null
        storeState.nextCursorConversation = "cursor-2"
        return Promise.resolve()
      })
      await act(async () => {
        buttonWithText("actions.retry").click()
        await Promise.resolve()
      })
      renderList()

      // The retry, then the fill asking for the page after it: the cleared
      // failure no longer blocks it.
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(3)
      expect(container.querySelector('[role="alert"]')).toBeNull()
    })

    test("asks for the next page again once a reload outside the list replaced the failed list", async () => {
      failNextRequestInStore()
      renderList()
      await settle()
      renderList()
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(1)

      // resetState() plus a direct loadMoreConversations() that succeeded.
      storeState.conversationListFailure = null
      storeState.conversations = Array.from({ length: 3 }, (_, i) => ({
        id: `n${i}`,
      }))
      storeState.filters = {}
      storeState.nextCursorConversation = "cursor-9"
      renderList()

      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(storeState.loadMoreConversations).toHaveBeenCalledTimes(2)
    })
  })
})

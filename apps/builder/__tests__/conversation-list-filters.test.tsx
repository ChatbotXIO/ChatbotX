import { ORPCError } from "@orpc/client"
import { NextIntlClientProvider } from "next-intl"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ChatStoreInitialState } from "../src/features/chat/store/chat-store"
import {
  buildConversationFilters,
  loadConversationFilterParams,
  normalizeInboxUrlFilters,
} from "../src/features/conversations/lib/conversation-filter-url"

const { mockFind, mockList } = vi.hoisted(() => ({
  mockFind: vi.fn(),
  mockList: vi.fn(),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    conversationsAPI: {
      findConversationAuthenticatedAPI: mockFind,
      listConversationsByPOSTAuthenticatedAPI: mockList,
    },
  },
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
const { mockToastError } = vi.hoisted(() => ({ mockToastError: vi.fn() }))
vi.mock("sonner", () => ({ toast: { error: mockToastError } }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/space/1/inbox",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@chatbotx.io/ui/hooks/use-mobile", () => ({
  useIsMobileState: () => false,
}))
// The Needs Attention chip has its own tests; it needs a QueryClient.
vi.mock(
  "@/features/conversation-intelligence/components/needs-attention-chip",
  () => ({
    NeedsAttentionChip: () => null,
  }),
)
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: { id: string }[]
    itemContent: (index: number, item: { id: string }) => ReactNode
  }) => (
    <ul>
      {data.map((item, index) => (
        <li data-row={item.id} key={item.id}>
          {itemContent(index, item)}
        </li>
      ))}
    </ul>
  ),
}))
// Parts of the pane that have nothing to do with the filters.
vi.mock("../src/features/conversations/conversation-item", () => ({
  default: ({ conversation }: { conversation: { id: string } }) => (
    <span>{conversation.id}</span>
  ),
}))
// The funnel's own fields are tested in conversation-funnel.test.tsx; this stand-in
// shows the one thing the list hands it: the condition count.
vi.mock("../src/features/conversations/conversation-filter", () => ({
  ConversationFilter: ({ conditionCount }: { conditionCount: number }) => (
    <span data-testid="funnel-count">{conditionCount}</span>
  ),
}))
vi.mock("../src/features/contacts/create-contact-dialog", () => ({
  CreateContactDialog: () => null,
}))
vi.mock("../src/features/users/provider/user-hook", () => ({
  useContactAssigneeOptions: () => [],
}))
vi.mock(
  "../src/features/conversations/components/filters/conversation-filter-toolbar",
  () => ({
    ConversationFilterToolbar: ({
      hasAdvancedFilters,
      onChange,
      onClearAll,
    }: {
      hasAdvancedFilters: boolean
      onChange: (next: {
        unread?: true
        aiState?: "handling"
        botCategory?: "human"
        assignedIds?: string[]
      }) => void
      onClearAll: () => void
    }) => (
      <>
        <span data-testid="has-advanced">{String(hasAdvancedFilters)}</span>
        <button
          data-testid="ai"
          onClick={() => onChange({ aiState: "handling" })}
          type="button"
        >
          ai
        </button>
        <button
          data-testid="bot"
          onClick={() => onChange({ botCategory: "human" })}
          type="button"
        >
          bot
        </button>
        <button
          data-testid="unread"
          onClick={() => onChange({ unread: true })}
          type="button"
        >
          unread
        </button>
        <button
          data-testid="assignee"
          onClick={() => onChange({ assignedIds: ["u_1"] })}
          type="button"
        >
          assignee
        </button>
        <button data-testid="all" onClick={() => onChange({})} type="button">
          all
        </button>
        <button data-testid="clear-all" onClick={onClearAll} type="button">
          clear
        </button>
      </>
    ),
  }),
)

const { createChatStore } = await import(
  "../src/features/chat/store/chat-store"
)
const { ChatStoreContext } = await import(
  "../src/features/chat/store/chat-store-provider"
)
const { default: ConversationList } = await import(
  "../src/features/conversations/conversation-list"
)

const stamp = new Date("2026-01-01T00:00:00Z")
const row = (id: string) => ({
  id,
  contactId: `contact-${id}`,
  workspaceId: "ws-1",
  messages: [],
  lastActivityAt: stamp,
  contactRepliedAt: null,
})

/** What the inbox page seeds for a URL: the server's build of the same filters. */
const seedFor = (
  query: Record<string, string>,
  rows: ReturnType<typeof row>[],
): ChatStoreInitialState => ({
  conversations: rows as never,
  nextCursorConversation: null,
  isFirstLoadConversation: false,
  filters: buildConversationFilters(
    {},
    normalizeInboxUrlFilters(loadConversationFilterParams(query)),
  ),
})

let container: HTMLDivElement | null = null
let root: Root | null = null

const mount = (initialState: ChatStoreInitialState, searchParams: string) => {
  const store = createChatStore(initialState)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  const renderWith = (search: string) =>
    act(() =>
      root?.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <NuqsTestingAdapter hasMemory searchParams={search}>
            <ChatStoreContext.Provider value={store}>
              <ConversationList workspaceId="ws-1" />
            </ChatStoreContext.Provider>
          </NuqsTestingAdapter>
        </NextIntlClientProvider>,
      ),
    )
  renderWith(searchParams)
  // What back / forward do: the URL changes under the mounted list.
  return { store, restoreUrl: renderWith }
}

/** The URL state changes the way back / forward change it: the toolbar writes it, the list follows. */
const clickToolbar = (
  id: "unread" | "ai" | "bot" | "all" | "clear-all" | "assignee",
) =>
  act(() =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click(),
  )

const rowIds = () =>
  Array.from(document.querySelectorAll("[data-row]")).map((element) =>
    element.getAttribute("data-row"),
  )

beforeEach(() => {
  mockList.mockResolvedValue({ data: [], nextCursor: null })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  vi.clearAllMocks()
})

describe("ConversationList and the filters of the URL", () => {
  test("a first page the server seeded for the URL is not fetched again", () => {
    mount(seedFor({ unread: "true" }, [row("1")]), "?unread=true")

    expect(mockList).not.toHaveBeenCalled()
    expect(rowIds()).toEqual(["1"])
  })

  test("an unseeded list loads once, with the filters of the URL", async () => {
    mount({ filters: { resolution: "all", tags: ["unread"] } }, "?unread=true")

    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1))
    expect(mockList.mock.calls[0]?.[0]).toMatchObject({
      cursor: "",
      tags: ["unread"],
    })
  })

  test("a first load that fails shows the error state with a retry, not an empty list", async () => {
    mockList.mockRejectedValueOnce(new Error("down"))
    mount({ filters: { resolution: "all" } }, "")

    await vi.waitFor(() =>
      expect(container?.querySelector('[role="alert"]')).not.toBeNull(),
    )
    expect(container?.textContent).not.toContain("No conversations")

    mockList.mockResolvedValueOnce({ data: [row("7")], nextCursor: null })
    const retry = Array.from(container?.querySelectorAll("button") ?? []).find(
      (button) => button.textContent === "Retry",
    )
    act(() => retry?.click())
    await vi.waitFor(() => expect(rowIds()).toEqual(["7"]))
  })

  test("a change of the URL's filters reloads the list for them, and back restores the first", async () => {
    const { store } = mount(seedFor({}, [row("1")]), "")
    expect(mockList).not.toHaveBeenCalled()

    mockList.mockResolvedValueOnce({ data: [row("2")], nextCursor: null })
    clickToolbar("unread")
    await vi.waitFor(() => expect(rowIds()).toEqual(["2"]))
    expect(store.getState().filters).toMatchObject({ tags: ["unread"] })
    expect(mockList.mock.calls[0]?.[0]).toMatchObject({
      cursor: "",
      tags: ["unread"],
    })

    mockList.mockResolvedValueOnce({ data: [row("1")], nextCursor: null })
    clickToolbar("all")
    await vi.waitFor(() => expect(rowIds()).toEqual(["1"]))
    expect(mockList).toHaveBeenCalledTimes(2)
    expect(mockList.mock.calls[1]?.[0].tags).toBeUndefined()
  })

  const typeKeyword = (text: string) => {
    const input = container?.querySelector<HTMLInputElement>(
      'input[name="keyword"]',
    )
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, text)
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return input
  }

  test("the header is the search box, Create contact and the funnel: no select and no search toggle", () => {
    mount(seedFor({}, [row("1")]), "")
    const header = container?.querySelector("form > div")

    // The search box is always there and is the header's first control.
    expect(
      header?.firstElementChild?.querySelector('input[name="keyword"]'),
    ).not.toBeNull()
    expect(container?.querySelector('[data-slot="select-trigger"]')).toBeNull()
    expect(container?.querySelector("svg.lucide-search")).toBeNull()
  })

  test("Enter in the search box does not submit the form", () => {
    mount(seedFor({}, [row("1")]), "")
    const input = container?.querySelector<HTMLInputElement>(
      'input[name="keyword"]',
    )
    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    })

    act(() => {
      input?.dispatchEvent(enter)
    })

    expect(enter.defaultPrevented).toBe(true)
  })

  test("the AI state is the only bot filter of the request, and Handled by is dropped next to it", async () => {
    mount(seedFor({}, [row("1")]), "")
    const lastRequest = () => mockList.mock.calls.at(-1)?.[0]

    clickToolbar("bot")
    await vi.waitFor(() =>
      expect(lastRequest()).toMatchObject({ botCategory: "human" }),
    )

    // The newest control wins: the AI option clears Handled by.
    clickToolbar("ai")
    await vi.waitFor(() =>
      expect(lastRequest()).toMatchObject({ aiState: "handling" }),
    )
    expect(lastRequest()).not.toHaveProperty("botCategory")
    for (const [request] of mockList.mock.calls) {
      expect(request.aiState !== undefined && request.botCategory).toBeFalsy()
    }
  })

  test("a link with botCategory=human lists as Handled by Human, with no AI state", () => {
    mount(seedFor({ botCategory: "human" }, [row("1")]), "?botCategory=human")

    // Nothing reloads: the seed and the URL ask for the same request.
    expect(mockList).not.toHaveBeenCalled()
    const { filters } = seedFor({ botCategory: "human" }, [])
    expect(filters).toMatchObject({ botCategory: "human" })
    expect(filters?.aiState).toBeUndefined()
  })

  test("the funnel's count comes from the URL's assignee and the form", () => {
    mount(seedFor({}, [row("1")]), "")
    const count = () =>
      container?.querySelector('[data-testid="funnel-count"]')?.textContent
    const hasAdvanced = () =>
      container?.querySelector('[data-testid="has-advanced"]')?.textContent
    expect(count()).toBe("0")
    expect(hasAdvanced()).toBe("false")

    clickToolbar("assignee")
    expect(count()).toBe("1")
    // The assignee is a URL filter, not one of the form's.
    expect(hasAdvanced()).toBe("false")
  })

  test("the search text, the toolbar and the funnel compose into one request", async () => {
    mount(seedFor({}, [row("1")]), "")
    typeKeyword("shoes")
    clickToolbar("unread")
    await vi.waitFor(() =>
      expect(mockList.mock.calls.at(-1)?.[0]).toMatchObject({
        keyword: "shoes",
        tags: ["unread"],
      }),
    )
    expect(mockList.mock.calls.at(-1)?.[0]).not.toHaveProperty("botCategory")
  })

  test("All conversations clears the toolbar's filters but keeps the search text", async () => {
    mount(seedFor({}, [row("1")]), "")
    const input = typeKeyword("shoes")
    clickToolbar("ai")
    await vi.waitFor(() =>
      expect(mockList.mock.calls.at(-1)?.[0]).toMatchObject({
        keyword: "shoes",
        aiState: "handling",
      }),
    )

    clickToolbar("clear-all")

    await vi.waitFor(() => {
      const last = mockList.mock.calls.at(-1)?.[0]
      expect(last.keyword).toBe("shoes")
      expect(last.aiState).toBeUndefined()
    })
    expect(input?.value).toBe("shoes")
  })

  test("a filter change keeps the open conversation open but lists only what the server returned", async () => {
    const { store } = mount(
      { ...seedFor({}, [row("1"), row("2")]), activeConversationId: "2" },
      "",
    )

    mockList.mockResolvedValueOnce({ data: [row("3")], nextCursor: null })
    clickToolbar("unread")

    await vi.waitFor(() => expect(rowIds()).toEqual(["3"]))
    // The thread keeps it (store row, retained flag); the list does not show it.
    expect(store.getState().activeConversationId).toBe("2")
    expect(store.getState().retainedConversationId).toBe("2")
    expect(store.getState().isRetainedConversationCarried).toBe(true)
  })

  test("a filter that matches nothing shows the empty state and no row for the open conversation", async () => {
    const { store } = mount(
      { ...seedFor({}, [row("1"), row("2")]), activeConversationId: "2" },
      "",
    )

    mockList.mockResolvedValueOnce({ data: [], nextCursor: null })
    clickToolbar("unread")

    await vi.waitFor(() =>
      expect(container?.textContent).toContain("No conversations"),
    )
    expect(rowIds()).toEqual([])
    expect(store.getState().activeConversationId).toBe("2")
  })

  test("an id the server no longer knows names the filter and offers to clear, not retry", async () => {
    mockList.mockRejectedValueOnce(
      new ORPCError("validation", {
        status: 422,
        message: "tagIds: unknown tag ids in this workspace: 1",
      }),
    )
    mount({ filters: { resolution: "all", tagIds: ["1"] } }, "?tagIds=1")

    await vi.waitFor(() =>
      expect(container?.querySelector('[role="alert"]')).not.toBeNull(),
    )
    const alert = container?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Has tags")
    const labels = Array.from(alert?.querySelectorAll("button") ?? []).map(
      (button) => button.textContent,
    )
    expect(labels).toEqual(["Clear filters"])
    expect(mockToastError).not.toHaveBeenCalled()

    mockList.mockResolvedValueOnce({ data: [row("5")], nextCursor: null })
    act(() => alert?.querySelector("button")?.click())
    await vi.waitFor(() => expect(rowIds()).toEqual(["5"]))
    expect(mockList.mock.calls[1]?.[0].tagIds).toBeUndefined()
  })

  test("a rate limit is retryable like a network error", async () => {
    mockList.mockRejectedValueOnce(
      new ORPCError("TOO_MANY_REQUESTS", { status: 429 }),
    )
    mount({ filters: { resolution: "all" } }, "")

    await vi.waitFor(() =>
      expect(container?.querySelector('[role="alert"]')).not.toBeNull(),
    )
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain(
      "Retry",
    )
  })
})

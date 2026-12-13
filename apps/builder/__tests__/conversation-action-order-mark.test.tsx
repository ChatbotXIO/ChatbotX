// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { ListConversationItemResource } from "../src/features/conversations/schema/resource"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

type OrderMarkResult = {
  data?: { orderMarkedAt: Date | null }
  serverError?: string
}
const { bindMock, executeAsyncMock, toastError, updateConversation } =
  vi.hoisted(() => ({
    bindMock: vi.fn(),
    executeAsyncMock: vi.fn(),
    toastError: vi.fn(),
    updateConversation: vi.fn(),
  }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: { name: string }) => ({
    execute: vi.fn(),
    executeAsync: action.name === "order-mark" ? executeAsyncMock : vi.fn(),
    isExecuting: false,
  }),
}))
// Each action binds to a named stand-in so the test can tell their options apart.
const named = (name: string) => ({
  bind: (...args: unknown[]) => {
    bindMock(name, ...args)
    return { name }
  },
})
vi.mock("@/features/conversations/actions/set-order-mark.action", () => ({
  setOrderMarkAction: named("order-mark"),
}))
vi.mock("@/features/conversations/actions/archive-conversation.action", () => ({
  archiveConversationAction: named("archive"),
}))
vi.mock("@/features/conversations/actions/follow-conversation.action", () => ({
  followConversationAction: named("follow"),
}))
vi.mock(
  "@/features/conversations/actions/unarchive-conversation.action",
  () => ({ unarchiveConversationAction: named("unarchive") }),
)
vi.mock(
  "@/features/conversations/actions/unfollow-conversation.action",
  () => ({ unfollowConversationAction: named("unfollow") }),
)
vi.mock("@/features/contacts/actions/block-contact.action", () => ({
  blockContactAction: named("block"),
}))
vi.mock("@/features/contacts/actions/unblock-contact.action", () => ({
  unblockContactAction: named("unblock"),
}))
vi.mock("@/features/contacts/components/remove-contact-dialog", () => ({
  default: () => null,
}))
vi.mock("@/features/conversations/hooks/use-mark-conversation-unread", () => ({
  useMarkConversationUnread: () => ({
    markAsUnread: vi.fn(),
    isMarkingUnread: false,
  }),
}))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: object) => unknown) =>
    selector({
      deleteConversation: vi.fn(),
      updateConversation,
      resetState: vi.fn(),
      loadMoreConversations: vi.fn(),
    }),
}))
vi.mock("sonner", () => ({ toast: { error: toastError } }))
// Render the menu inline so its items are in the document without opening it.
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: () => null,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode
    onClick?: () => void
    disabled?: boolean
  }) => (
    <button disabled={disabled} onClick={onClick} type="button">
      {children}
    </button>
  ),
}))

const { ConversationAction } = await import(
  "../src/features/conversations/conversation-action"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  vi.clearAllMocks()
})

const buildConversation = (overrides: Partial<ListConversationItemResource>) =>
  ({
    id: "c-1",
    contactId: "contact-1",
    contact: null,
    archivedAt: null,
    followed: false,
    sourceId: "post-9",
    orderMarkedAt: null,
    ...overrides,
  }) as ListConversationItemResource

const render = (overrides: Partial<ListConversationItemResource>) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <ConversationAction conversation={buildConversation(overrides)} />,
    ),
  )
}

// Same mounted component, another conversation: how the message head swaps threads.
const rerender = (overrides: Partial<ListConversationItemResource>) =>
  act(() =>
    root?.render(
      <ConversationAction conversation={buildConversation(overrides)} />,
    ),
  )

const deferred = () => {
  let resolve: (result: OrderMarkResult) => void = () => undefined
  const promise = new Promise<OrderMarkResult>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const item = (label: string) =>
  Array.from(container?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent === label,
  )

describe("ConversationAction order mark item", () => {
  test("is bound to its workspace and conversation", () => {
    render({})
    expect(bindMock).toHaveBeenCalledWith("order-mark", null, "ws-1", "c-1")
  })

  test("a comment thread offers to mark, and one click marks", () => {
    executeAsyncMock.mockResolvedValue({})
    render({})
    act(() => item("inboxFilters.orderMark.mark")?.click())
    expect(executeAsyncMock).toHaveBeenCalledWith({ marked: true })
    expect(item("inboxFilters.orderMark.unmark")).toBeUndefined()
  })

  test("a marked thread offers to remove the mark", () => {
    executeAsyncMock.mockResolvedValue({})
    render({ orderMarkedAt: new Date("2026-12-01T00:00:00Z") })
    act(() => item("inboxFilters.orderMark.unmark")?.click())
    expect(executeAsyncMock).toHaveBeenCalledWith({ marked: false })
    expect(item("inboxFilters.orderMark.mark")).toBeUndefined()
  })

  test.each([
    ["a direct conversation", null],
    ["an email conversation", "email:thread-1"],
  ])("is not offered on %s", (_name, sourceId) => {
    render({ sourceId })
    expect(item("inboxFilters.orderMark.mark")).toBeUndefined()
    expect(item("inboxFilters.orderMark.unmark")).toBeUndefined()
  })

  test("the row takes the state the server answers with", async () => {
    const markedAt = new Date("2026-12-02T03:04:05Z")
    executeAsyncMock.mockResolvedValueOnce({
      data: { orderMarkedAt: markedAt },
    })
    render({})
    await act(async () => item("inboxFilters.orderMark.mark")?.click())
    expect(updateConversation).toHaveBeenLastCalledWith("c-1", {
      orderMarkedAt: markedAt,
    })

    executeAsyncMock.mockResolvedValueOnce({ data: { orderMarkedAt: null } })
    await act(async () => item("inboxFilters.orderMark.mark")?.click())
    expect(updateConversation).toHaveBeenLastCalledWith("c-1", {
      orderMarkedAt: null,
    })
  })

  test("a refusal shows the server's message, or a generic one, and leaves the row alone", async () => {
    render({})
    executeAsyncMock.mockResolvedValueOnce({
      serverError: "Conversation not found",
    })
    await act(async () => item("inboxFilters.orderMark.mark")?.click())
    expect(toastError).toHaveBeenLastCalledWith("Conversation not found")

    executeAsyncMock.mockResolvedValueOnce({})
    await act(async () => item("inboxFilters.orderMark.mark")?.click())
    expect(toastError).toHaveBeenLastCalledWith("inboxFilters.orderMark.error")
    expect(updateConversation).not.toHaveBeenCalled()
  })

  test("the answer lands on the clicked thread after another one was opened", async () => {
    const pending = deferred()
    executeAsyncMock.mockReturnValueOnce(pending.promise)
    render({ id: "thread-a" })
    act(() => item("inboxFilters.orderMark.mark")?.click())

    rerender({ id: "thread-b" })
    const markedAt = new Date("2026-12-03T00:00:00Z")
    await act(async () =>
      pending.resolve({ data: { orderMarkedAt: markedAt } }),
    )

    expect(updateConversation).toHaveBeenCalledTimes(1)
    expect(updateConversation).toHaveBeenCalledWith("thread-a", {
      orderMarkedAt: markedAt,
    })
  })

  test("another thread's request does not disable this thread's item", async () => {
    const pending = deferred()
    executeAsyncMock.mockReturnValueOnce(pending.promise)
    render({ id: "thread-a" })
    act(() => item("inboxFilters.orderMark.mark")?.click())
    expect(item("inboxFilters.orderMark.mark")?.disabled).toBe(true)

    rerender({ id: "thread-b" })
    expect(item("inboxFilters.orderMark.mark")?.disabled).toBe(false)
    await act(async () => pending.resolve({}))
  })

  test("a refusal toasts even after another thread was opened", async () => {
    const pending = deferred()
    executeAsyncMock.mockReturnValueOnce(pending.promise)
    render({ id: "thread-a" })
    act(() => item("inboxFilters.orderMark.mark")?.click())
    rerender({ id: "thread-b" })
    await act(async () => pending.resolve({ serverError: "Nope" }))
    expect(toastError).toHaveBeenCalledWith("Nope")
    expect(updateConversation).not.toHaveBeenCalled()
  })
})

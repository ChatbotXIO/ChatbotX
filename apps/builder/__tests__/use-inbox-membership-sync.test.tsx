import { ORPCError } from "@orpc/client"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ConversationFilters } from "../src/features/chat/store/chat-store"
import type { InboxMembershipSync } from "../src/features/chat/use-inbox-membership-sync"
import {
  MEMBERSHIP_COALESCE_MS,
  MEMBERSHIP_MIN_REQUEST_SPACING_MS,
} from "../src/features/conversations/lib/inbox-membership-refresher"

const { mockList, mockRecheck } = vi.hoisted(() => ({
  mockList: vi.fn(),
  mockRecheck: vi.fn(),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    conversationsAPI: {
      listConversationsByPOSTAuthenticatedAPI: mockList,
      recheckConversationMembershipAuthenticatedAPI: mockRecheck,
    },
  },
}))
const { realtime } = vi.hoisted(() => ({ realtime: { resyncCount: 0 } }))
vi.mock("@/features/realtime/workspace-realtime-provider", () => ({
  useWorkspaceRealtimeContext: () => ({ resyncCount: realtime.resyncCount }),
}))
const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }))
vi.mock("@/lib/log", () => ({
  logger: { warn: warnMock, error: vi.fn(), info: vi.fn() },
}))

const { createChatStore } = await import(
  "../src/features/chat/store/chat-store"
)
const { ChatStoreContext } = await import(
  "../src/features/chat/store/chat-store-provider"
)
const { FILTER_REFRESH_INTERVAL_MS, useInboxMembershipSync } = await import(
  "../src/features/chat/use-inbox-membership-sync"
)

const stamp = new Date("2026-01-01T00:00:00Z")
const conversation = (id: string, contactId: string) => ({
  id,
  contactId,
  workspaceId: "ws-1",
  messages: [],
  lastActivityAt: stamp,
  contactRepliedAt: null,
})

let visibility: DocumentVisibilityState = "visible"
let root: Root | null = null
let container: HTMLElement | null = null

beforeEach(() => {
  vi.useFakeTimers()
  visibility = "visible"
  realtime.resyncCount = 0
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  })
  mockList.mockResolvedValue({ data: [], nextCursor: null })
  mockRecheck.mockImplementation(
    async ({ conversationIds }: { conversationIds: string[] }) => ({
      data: conversationIds.map((id) => ({
        id,
        lastActivityAt: stamp,
        contactRepliedAt: null,
      })),
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  vi.useRealTimers()
  vi.clearAllMocks()
})

/** Mounts the hook on a real store holding conversations 1 (contact a) and 2 (contact b). */
const mountSync = (filters: ConversationFilters) => {
  const store = createChatStore()
  store.setState({
    isFirstLoadConversation: false,
    conversations: [conversation("1", "a"), conversation("2", "b")] as never,
    filters,
  })
  let sync: InboxMembershipSync | null = null
  const Probe = () => {
    sync = useInboxMembershipSync("ws-1")
    return null
  }
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  const render = () =>
    act(() =>
      root?.render(
        <ChatStoreContext.Provider value={store}>
          <Probe />
        </ChatStoreContext.Provider>,
      ),
    )
  render()
  return {
    store,
    rerender: render,
    sync: () => {
      if (!sync) {
        throw new Error("hook not mounted")
      }
      return sync
    },
  }
}

const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe("useInboxMembershipSync: which events cost a request", () => {
  test("an unfiltered list asks nothing", async () => {
    const { sync } = mountSync({})
    sync().notifyConversations(["1"], "message")
    sync().notifyConversations(["1"], "assignment")
    sync().notifyContactTags(["a"])
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a message event re-checks the row only when a filter depends on messages", async () => {
    const { sync } = mountSync({ tags: ["unread"] })
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1"], tags: ["unread"] }),
    )
  })

  test("a message re-checks a Closed list (a new message reopens a completed task) and not an All list", async () => {
    const closed = mountSync({ resolution: "closed" })
    closed.sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1"], resolution: "closed" }),
    )

    mockRecheck.mockClear()
    const all = mountSync({ resolution: "all" })
    all.sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a channel or bot filter is never moved by an event", async () => {
    const { sync } = mountSync({ channel: "whatsapp", aiState: "handling" })
    sync().notifyConversations(["1"], "message")
    sync().notifyConversations(["1"], "assignment")
    sync().notifyContactTags(["a"])
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a routing event re-checks the row only when the provider AI filter is on", async () => {
    const without = mountSync({ channel: "whatsapp", aiState: "handling" })
    without.sync().notifyConversations(["1"], "routing")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()

    act(() => root?.unmount())
    container?.remove()
    const withFilter = mountSync({ providerAiState: "handedOver" })
    withFilter.sync().notifyConversations(["1"], "routing")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationIds: ["1"],
        providerAiState: "handedOver",
      }),
    )
  })

  test("an assignment event matters only with an assignee filter", async () => {
    const withoutAssignee = mountSync({ tags: ["unread"] })
    withoutAssignee.sync().notifyConversations(["1"], "assignment")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()

    act(() => root?.unmount())
    container?.remove()
    const withAssignee = mountSync({ assignedIds: ["u_1"] })
    withAssignee.sync().notifyConversations(["1"], "assignment")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)
  })

  test("a tag event re-checks the loaded rows of those contacts, and refreshes the first page", async () => {
    const { sync } = mountSync({ tagIds: ["7"] })
    sync().notifyContactTags(["b"])
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["2"] }),
    )
    expect(mockList).toHaveBeenCalledTimes(1)
  })

  test("a message event for a conversation that is not loaded refreshes the first page; for a loaded one it only re-checks", async () => {
    // How a carried conversation that now matches comes back after "Mark as
    // unread": the close already dropped it, so its id is not loaded.
    const notLoaded = mountSync({ tags: ["unread"] })
    notLoaded.sync().notifyConversations(["3"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockList).toHaveBeenCalledTimes(1)

    act(() => root?.unmount())
    container?.remove()
    mockList.mockClear()

    const loaded = mountSync({ tags: ["unread"] })
    loaded.sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockList).not.toHaveBeenCalled()
  })

  test("a tag event is ignored by a list without a tag filter", async () => {
    const { sync } = mountSync({ tags: ["unread"] })
    sync().notifyContactTags(["a"])
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a request the server rejects is dropped, not retried", async () => {
    mockRecheck.mockRejectedValue(
      new ORPCError("UNPROCESSABLE_CONTENT", { status: 422 }),
    )
    const { sync } = mountSync({ tags: ["unread"] })
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    await settle(60_000)
    expect(mockRecheck).toHaveBeenCalledTimes(1)
    expect(warnMock).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["a rate limit", "TOO_MANY_REQUESTS", 429],
    ["a request timeout", "TIMEOUT", 408],
  ])("%s is asked again, never given up", async (_name, code, status) => {
    mockRecheck.mockRejectedValueOnce(new ORPCError(code, { status }))
    const { sync } = mountSync({ tags: ["unread"] })
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    await settle(10_000)
    expect(mockRecheck).toHaveBeenCalledTimes(2)
    expect(warnMock).not.toHaveBeenCalled()
  })

  test("ids that wait when the filters are cleared send no request", async () => {
    const { sync, store } = mountSync({ tags: ["unread"] })
    sync().notifyConversations(["1"], "message")
    act(() => store.getState().setFilters({}))
    await settle(MEMBERSHIP_COALESCE_MS + 10_000)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a server error is asked again", async () => {
    mockRecheck.mockRejectedValueOnce(
      new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }),
    )
    const { sync } = mountSync({ tags: ["unread"] })
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    await settle(10_000)
    expect(mockRecheck).toHaveBeenCalledTimes(2)
  })

  test("steady events still cost one request per spacing", async () => {
    const { sync } = mountSync({ tags: ["unread"] })
    for (let second = 0; second < 8; second += 1) {
      sync().notifyConversations(["1"], "message")
      await settle(1000)
    }
    expect(mockRecheck.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(8000 / MEMBERSHIP_MIN_REQUEST_SPACING_MS) + 1,
    )
  })
})

describe("useInboxMembershipSync: lists no event follows", () => {
  test("an order filter is re-checked on the interval", async () => {
    mountSync({ hasOrder: true })
    await settle(FILTER_REFRESH_INTERVAL_MS + MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1", "2"] }),
    )
    expect(mockList).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["hasPhone", { hasPhone: false }],
    ["hasEmail", { hasEmail: true }],
  ] as const)("a %s filter is re-checked on the interval (a change made elsewhere has no event)", async (_name, filters) => {
    mountSync(filters)
    await settle(FILTER_REFRESH_INTERVAL_MS + MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1", "2"] }),
    )
  })

  test.each([
    ["hasPhone", { hasPhone: false }],
    ["hasEmail", { hasEmail: true }],
  ] as const)("a customer message re-checks the conversation of a %s filter at once, before the interval", async (_name, filters) => {
    const { sync } = mountSync(filters)
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1"] }),
    )
  })

  test("a list that events do follow has no interval", async () => {
    mountSync({ tags: ["unread"] })
    await settle(FILTER_REFRESH_INTERVAL_MS * 3)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a hidden tab is not refreshed", async () => {
    mountSync({ postIds: ["9"] })
    visibility = "hidden"
    await settle(FILTER_REFRESH_INTERVAL_MS * 2)
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("coming back to the tab refreshes only when a pass is due", async () => {
    mountSync({ postIds: ["9"] })
    await settle(FILTER_REFRESH_INTERVAL_MS + MEMBERSHIP_COALESCE_MS)
    mockRecheck.mockClear()

    await settle(10_000)
    act(() => document.dispatchEvent(new Event("visibilitychange")))
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()

    visibility = "hidden"
    await settle(FILTER_REFRESH_INTERVAL_MS)
    visibility = "visible"
    act(() => document.dispatchEvent(new Event("visibilitychange")))
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)
  })
})

describe("useInboxMembershipSync: after the gateway could not replay missed events", () => {
  test("a filtered list refreshes its first page and re-checks its loaded rows", async () => {
    const { rerender } = mountSync({ tags: ["unread"] })
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).not.toHaveBeenCalled()

    realtime.resyncCount = 1
    rerender()
    await settle(MEMBERSHIP_COALESCE_MS)

    expect(mockList).toHaveBeenCalledTimes(1)
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ conversationIds: ["1", "2"] }),
    )
  })

  test("an unfiltered list asks nothing", async () => {
    const { rerender } = mountSync({})

    realtime.resyncCount = 1
    rerender()
    await settle(MEMBERSHIP_COALESCE_MS)

    expect(mockList).not.toHaveBeenCalled()
    expect(mockRecheck).not.toHaveBeenCalled()
  })

  test("a mount after an earlier resync, and a re-render with the same count, ask nothing", async () => {
    realtime.resyncCount = 1
    const { rerender } = mountSync({ tags: ["unread"] })
    await settle(MEMBERSHIP_COALESCE_MS + MEMBERSHIP_MIN_REQUEST_SPACING_MS)
    mockRecheck.mockClear()
    mockList.mockClear()

    rerender()
    await settle(MEMBERSHIP_COALESCE_MS + MEMBERSHIP_MIN_REQUEST_SPACING_MS)

    expect(mockList).not.toHaveBeenCalled()
    expect(mockRecheck).not.toHaveBeenCalled()
  })
})

describe("useInboxMembershipSync: answers against list requests", () => {
  type Rows = { id: string; lastActivityAt: Date; contactRepliedAt: null }[]
  const memberRows = (ids: string[]): Rows =>
    ids.map((id) => ({ id, lastActivityAt: stamp, contactRepliedAt: null }))
  const listedRows = (ids: string[]) => ({
    data: ids.map((id) => conversation(id, `contact-${id}`)),
    nextCursor: null,
  })
  const loadedIds = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((row) => row.id)

  test("a reset with the same filters drops an answer asked before it", async () => {
    const { sync, store } = mountSync({ resolution: "closed" })
    const answer = Promise.withResolvers<{ data: Rows }>()
    mockRecheck.mockImplementationOnce(() => answer.promise)
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)

    // The conversation is completed: the list reloads and lists it.
    act(() => store.getState().resetState())
    mockList.mockResolvedValueOnce(listedRows(["1", "2"]))
    await act(() => store.getState().loadMoreConversations("ws-1"))
    answer.resolve({ data: memberRows([]) })
    await settle(0)

    expect(loadedIds(store)).toEqual(["1", "2"])
  })

  test("an answer sent before a list request started does not suppress that request's rows", async () => {
    const { sync, store } = mountSync({ tags: ["unread"] })
    const answer = Promise.withResolvers<{ data: Rows }>()
    mockRecheck.mockImplementationOnce(() => answer.promise)
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    const head = Promise.withResolvers<ReturnType<typeof listedRows>>()
    mockList.mockImplementationOnce(() => head.promise)
    act(() => store.getState().scheduleConversationHeadRefresh("ws-1"))

    answer.resolve({ data: memberRows(["2"]) })
    await settle(0)
    expect(loadedIds(store)).toEqual(["2"])
    head.resolve(listedRows(["1", "2"]))
    await settle(0)

    expect(loadedIds(store).sort()).toEqual(["1", "2"])
  })

  test("an answer sent before a list request started does not remove what that request listed", async () => {
    const { sync, store } = mountSync({ tags: ["unread"] })
    const answer = Promise.withResolvers<{ data: Rows }>()
    mockRecheck.mockImplementationOnce(() => answer.promise)
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    mockList.mockResolvedValueOnce(listedRows(["1", "2"]))
    act(() => store.getState().scheduleConversationHeadRefresh("ws-1"))
    await settle(0)

    answer.resolve({ data: memberRows(["2"]) })
    await settle(0)

    expect(loadedIds(store).sort()).toEqual(["1", "2"])
  })

  test("an answer sent after a list request started still removes a row that request listed", async () => {
    const { sync, store } = mountSync({ tags: ["unread"] })
    const head = Promise.withResolvers<ReturnType<typeof listedRows>>()
    mockList.mockImplementationOnce(() => head.promise)
    act(() => store.getState().scheduleConversationHeadRefresh("ws-1"))
    mockRecheck.mockResolvedValueOnce({ data: memberRows(["2"]) })
    sync().notifyConversations(["1"], "message")
    await settle(MEMBERSHIP_COALESCE_MS)
    expect(mockRecheck).toHaveBeenCalledTimes(1)

    head.resolve(listedRows(["1", "2"]))
    await settle(0)

    expect(loadedIds(store).sort()).toEqual(["2"])
  })
})

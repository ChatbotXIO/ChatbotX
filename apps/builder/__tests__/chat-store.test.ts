import { ORPCError } from "@orpc/client"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindConversationAuthenticatedAPI,
  mockListConversationsByPOSTAuthenticatedAPI,
  mockListMessagesAuthenticatedAPI,
  mockGetPostDetailsAuthenticatedAPI,
} = vi.hoisted(() => ({
  mockFindConversationAuthenticatedAPI: vi.fn(),
  mockListConversationsByPOSTAuthenticatedAPI: vi.fn(),
  mockListMessagesAuthenticatedAPI: vi.fn(),
  mockGetPostDetailsAuthenticatedAPI: vi.fn(),
}))

vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    conversationsAPI: {
      findConversationAuthenticatedAPI: mockFindConversationAuthenticatedAPI,
      getPostDetailsAuthenticatedAPI: mockGetPostDetailsAuthenticatedAPI,
      listConversationsByPOSTAuthenticatedAPI:
        mockListConversationsByPOSTAuthenticatedAPI,
    },
    messagesAPI: {
      listMessagesAuthenticatedAPI: mockListMessagesAuthenticatedAPI,
    },
  },
}))

const { loggerWarnMock } = vi.hoisted(() => ({ loggerWarnMock: vi.fn() }))
vi.mock("@/lib/log", () => ({
  logger: { warn: loggerWarnMock, error: vi.fn(), info: vi.fn() },
}))

const { useComposerDraftStore } = await import(
  "../src/features/messages/store/composer-draft-store"
)
const { createComposerDraft, setDraftText } = await import(
  "../src/features/messages/lib/composer-draft"
)
const { setReplyDestination } = await import(
  "../src/features/messages/lib/composer-draft-send"
)

const {
  createChatStore,
  selectHasNextConversationPage,
  selectListedConversationCount,
  selectVisibleConversations,
} = await import("../src/features/chat/store/chat-store")

type TestConversation = {
  id: string
  workspaceId: string
  contactId: string
  messages: unknown[]
  lastActivityAt: Date | null
  agentLastReadAt?: Date | null
  adminRepliedAt?: Date | null
}

type TestMessage = {
  id: string
  workspaceId: string
  conversationId: string
  createdAt: Date
  messageType: string
  clientId?: string | null
  senderType?: string
  senderId?: string | null
}

const makeConversation = (id: string, lastActivityAt: Date) =>
  ({
    id,
    workspaceId: "ws-1",
    contactId: `contact-${id}`,
    messages: [],
    lastActivityAt,
  }) as TestConversation

const makeMessage = (
  conversationId: string,
  createdAt: Date,
  id = `msg-${conversationId}`,
) =>
  ({
    id,
    workspaceId: "ws-1",
    conversationId,
    createdAt,
    messageType: "incoming",
  }) as TestMessage

const makeOutgoingMessage = (
  conversationId: string,
  createdAt: Date,
  senderType: "user" | "api" | "bot" | "system",
  // `received-message` stamps a channel echo senderType "user" with a null
  // senderId; `createOutgoing` always carries the acting user's id.
  senderId: string | null = senderType === "user" ? "user-1" : null,
) =>
  ({
    ...makeMessage(conversationId, createdAt),
    id: `msg-${conversationId}-${senderType}`,
    messageType: "outgoing",
    senderType,
    senderId,
  }) as TestMessage

const setConversationUrl = (conversationId: string | null) => {
  window.history.replaceState(
    {},
    "",
    conversationId ? `/?conversationId=${conversationId}` : "/",
  )
}

const mockConversationPage = (
  conversations: TestConversation[],
  nextCursor: string | null = null,
) => {
  mockListConversationsByPOSTAuthenticatedAPI.mockResolvedValue({
    data: conversations,
    nextCursor,
  })
}

describe("chat store conversation updates", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setConversationUrl(null)
  })

  test("initActiveConversationFromUrl moves an already loaded conversation to the top without fetching it", async () => {
    const store = createChatStore()
    const first = makeConversation(
      "conv-first",
      new Date("2026-01-01T00:00:00Z"),
    )
    const loaded = makeConversation(
      "conv-deep-link",
      new Date("2026-01-01T01:00:00Z"),
    )
    store.setState({
      conversations: [first, loaded] as never,
      messages: [
        makeMessage("conv-first", new Date("2026-01-01T02:00:00Z")),
      ] as never,
    })
    setConversationUrl("conv-deep-link")

    await store.getState().initActiveConversationFromUrl("ws-1")

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().activeConversationId).toBe("conv-deep-link")
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
    expect(store.getState().conversations).toEqual([loaded, first])
    expect(store.getState().messages).toEqual([])
  })

  test("initActiveConversationFromUrl fetches, prepends, and selects a missing conversation", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-existing",
      new Date("2026-01-01T00:00:00Z"),
    )
    const deepLinked = makeConversation(
      "conv-deep-link",
      new Date("2026-01-02T00:00:00Z"),
    )
    store.setState({ conversations: [existing] as never })
    setConversationUrl("conv-deep-link")
    mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: deepLinked })

    await store.getState().initActiveConversationFromUrl("ws-1")

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-deep-link",
    })
    expect(store.getState().conversations).toEqual([deepLinked, existing])
    expect(store.getState().activeConversationId).toBe("conv-deep-link")
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  describe("a conversation fetched because the list does not hold it", () => {
    const stamp = new Date("2026-01-01T00:00:00Z")
    const fetched = makeConversation("conv-direct", stamp)
    const filteredStore = (filters: Record<string, unknown>) => {
      const store = createChatStore()
      store.setState({
        isFirstLoadConversation: false,
        filters: filters as never,
        conversations: [makeConversation("conv-comment", stamp)] as never,
      })
      mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: fetched })
      return store
    }

    test("is kept, not counted and dropped once another is opened, when the URL opens it under a filter", async () => {
      const store = filteredStore({ kind: "comment" })
      setConversationUrl("conv-direct")

      await store.getState().initActiveConversationFromUrl("ws-1")

      expect(store.getState().retainedConversationId).toBe("conv-direct")
      expect(store.getState().isRetainedConversationCarried).toBe(true)
      expect(selectListedConversationCount(store.getState())).toBe(1)
      // The thread still finds it; the list does not render it.
      expect(store.getState().conversations.map(({ id }) => id)).toContain(
        "conv-direct",
      )
      expect(
        selectVisibleConversations(
          store.getState().conversations,
          store.getState(),
        ).map(({ id }) => id),
      ).toEqual(["conv-comment"])

      store.getState().setActiveConversationId("conv-comment")

      expect(store.getState().conversations.map(({ id }) => id)).toEqual([
        "conv-comment",
      ])
    })

    test("is kept when openConversation opens one outside the filters", async () => {
      const store = filteredStore({ tagIds: ["7"] })

      await store.getState().openConversation("ws-1", "conv-direct")

      expect(store.getState().retainedConversationId).toBe("conv-direct")
      expect(store.getState().isRetainedConversationCarried).toBe(true)
    })

    test("returns as a normal row when the list holds it by the time the lookup finishes", async () => {
      const store = filteredStore({ kind: "comment" })
      mockFindConversationAuthenticatedAPI.mockImplementation(() => {
        // The list was reloaded meanwhile and now holds the conversation.
        store.setState({
          conversations: [
            makeConversation("conv-comment", stamp),
            fetched,
          ] as never,
        })
        return Promise.resolve({ data: fetched })
      })

      await store.getState().openConversation("ws-1", "conv-direct")

      expect(store.getState().retainedConversationId).toBeNull()
      expect(store.getState().isRetainedConversationCarried).toBe(false)
      expect(
        selectVisibleConversations(
          store.getState().conversations,
          store.getState(),
        ).map(({ id }) => id),
      ).toContain("conv-direct")
    })

    test("is a normal row of an unfiltered list", async () => {
      const store = filteredStore({})

      await store.getState().openConversation("ws-1", "conv-direct")

      expect(store.getState().retainedConversationId).toBeNull()
      expect(selectListedConversationCount(store.getState())).toBe(2)
      expect(
        selectVisibleConversations(
          store.getState().conversations,
          store.getState(),
        ),
      ).toHaveLength(2)
    })
  })

  test("initActiveConversationFromUrl leaves selection empty when the URL conversation cannot be loaded", async () => {
    const store = createChatStore()
    setConversationUrl("conv-missing")
    mockFindConversationAuthenticatedAPI.mockRejectedValue(new Error("missing"))

    await store.getState().initActiveConversationFromUrl("ws-1")

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-missing",
    })
    expect(store.getState().activeConversationId).toBeNull()
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  test("an obsolete evidence lookup cannot select another thread or clear the new target", async () => {
    const store = createChatStore()
    const {
      beginEvidence,
      openEvidence,
      finishEvidence,
      setActiveConversationId,
      cancelConversationSwitch,
    } = store.getState()
    setActiveConversationId("a")
    const first = beginEvidence()
    const latest = beginEvidence()
    const target = {
      workspaceId: "ws",
      conversationId: "a",
      messageId: "m2",
      nonce: latest,
    }
    await openEvidence(target)
    expect(
      await openEvidence({ ...target, conversationId: "b", nonce: first }),
    ).toBe(false)
    expect(finishEvidence(first)).toBe(false)
    expect(store.getState().evidenceTarget).toEqual(target)
    cancelConversationSwitch()
    expect(store.getState().evidenceTarget).toBeNull()
    await openEvidence({ ...target, nonce: beginEvidence() })
    setActiveConversationId("c")
    expect(store.getState().evidenceTarget).toBeNull()
  })
  test("openConversation selects an already-loaded conversation without fetching it", async () => {
    const store = createChatStore()
    const first = makeConversation(
      "conv-first",
      new Date("2026-01-01T00:00:00Z"),
    )
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-01T01:00:00Z"),
    )
    store.setState({ conversations: [first, target] as never })

    await store.getState().openConversation("ws-1", "conv-target")

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().activeConversationId).toBe("conv-target")
    expect(store.getState().conversations).toEqual([target, first])
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  test("openConversation moves the opened conversation to the top", async () => {
    const store = createChatStore()
    const active = makeConversation(
      "conv-active",
      new Date("2026-01-01T02:00:00Z"),
    )
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-01T01:00:00Z"),
    )
    const other = makeConversation(
      "conv-other",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({
      activeConversationId: active.id,
      conversations: [active, target, other] as never,
    })

    await store.getState().openConversation("ws-1", target.id)

    expect(store.getState().activeConversationId).toBe(target.id)
    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      target.id,
      active.id,
      other.id,
    ])
  })

  test("openConversation fetches a missing conversation and prepends it", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-existing",
      new Date("2026-01-01T00:00:00Z"),
    )
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-02T00:00:00Z"),
    )
    store.setState({
      activeConversationId: existing.id,
      conversations: [existing] as never,
    })
    mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: target })

    await store.getState().openConversation("ws-1", "conv-target")

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-target",
    })
    expect(store.getState().conversations).toEqual([target, existing])
    expect(store.getState().activeConversationId).toBe("conv-target")
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  // `openConversation` must not silently no-op while
  // `isBootstrappingUrlConversation` is true: `chat-realtime.tsx`'s bridge has
  // already set the `conversationId` URL param, so a no-op would leave the
  // URL and the actual selection disagreeing. It must wait the bootstrap out
  // and then proceed.
  test("openConversation waits out an in-flight bootstrap instead of no-oping", async () => {
    const store = createChatStore()
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({ isBootstrappingUrlConversation: true })

    const openPromise = store.getState().openConversation("ws-1", "conv-target")

    // Still bootstrapping — must not have proceeded yet.
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()

    mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: target })
    store.setState({ isBootstrappingUrlConversation: false })

    await openPromise

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-target",
    })
    expect(store.getState().activeConversationId).toBe("conv-target")
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  // Two `openConversation` calls queued behind the SAME in-flight bootstrap
  // must not both proceed once it clears, racing for whichever finishes
  // last. The last REQUESTED call owns the load; an earlier, now-superseded call must
  // resolve `false` without fetching anything.
  test("openConversation resolves false for an earlier-queued call once a newer one supersedes it", async () => {
    const store = createChatStore()
    const convA = makeConversation("conv-a", new Date("2026-01-01T00:00:00Z"))
    const convB = makeConversation("conv-b", new Date("2026-01-01T01:00:00Z"))
    mockFindConversationAuthenticatedAPI.mockImplementation(
      async ({ id }: { id: string }) => ({
        data: id === "conv-a" ? convA : convB,
      }),
    )
    store.setState({ isBootstrappingUrlConversation: true })

    const openA = store.getState().openConversation("ws-1", "conv-a")
    const openB = store.getState().openConversation("ws-1", "conv-b")

    store.setState({ isBootstrappingUrlConversation: false })

    const [resultA, resultB] = await Promise.all([openA, openB])

    expect(resultA).toBe(false)
    expect(resultB).toBe(true)
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "conv-a" }),
    )
    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-b",
    })
    expect(store.getState().activeConversationId).toBe("conv-b")
  })

  test("openConversation is a no-op when the conversation is already active", async () => {
    const store = createChatStore()
    store.setState({ activeConversationId: "conv-target" })

    await store.getState().openConversation("ws-1", "conv-target")

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("openConversation logs and leaves selection unchanged when the fetch fails", async () => {
    const store = createChatStore()
    mockFindConversationAuthenticatedAPI.mockRejectedValue(new Error("missing"))

    await store.getState().openConversation("ws-1", "conv-missing")

    expect(store.getState().activeConversationId).toBeNull()
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-missing" }),
      expect.any(String),
    )
  })

  test("initActiveConversationFromUrl is a no-op without a conversation id in the URL", async () => {
    const store = createChatStore()

    await store.getState().initActiveConversationFromUrl("ws-1")

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().activeConversationId).toBeNull()
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  test("loadMoreConversations appends only conversations not already present", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const duplicate = {
      ...existing,
      messages: [{ id: "fresh-message" }],
    }
    // Older than the loaded row: a deeper page sorts after it.
    const next = makeConversation("conv-2", new Date("2025-12-31T23:00:00Z"))
    store.setState({
      conversations: [existing] as never,
      nextCursorConversation: "cursor-1",
    })
    mockConversationPage([duplicate, next] as TestConversation[])

    await store.getState().loadMoreConversations("ws-1")

    expect(store.getState().conversations.map((c) => c.id)).toEqual([
      "conv-1",
      "conv-2",
    ])
    expect(store.getState().conversations[0]).toBe(existing)
  })

  test("loadMoreConversations does not refetch once pagination is exhausted", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({
      isFirstLoadConversation: false,
      conversations: [existing] as never,
      nextCursorConversation: null,
    })

    await store.getState().loadMoreConversations("ws-1")

    expect(mockListConversationsByPOSTAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().conversations).toEqual([existing])
  })

  test("loadMoreConversations fetches from an empty, never-loaded store", async () => {
    const store = createChatStore()
    mockConversationPage([])

    await store.getState().loadMoreConversations("ws-1")

    expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(1)
  })

  test("loadMoreConversations does not refetch an inbox that loaded empty", async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      conversations: [],
      nextCursorConversation: null,
    })

    await store.getState().loadMoreConversations("ws-1")

    expect(mockListConversationsByPOSTAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("loadMoreConversations does not auto-select the first item when a URL conversation id exists", async () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    setConversationUrl("conv-missing")
    mockConversationPage([first])

    await store.getState().loadMoreConversations("ws-1")

    expect(store.getState().activeConversationId).toBeNull()
  })

  // Opening a thread marks it read, so the page load must never pick one on
  // the agent's behalf: the inbox stays on the empty state until they click.
  test("loadMoreConversations never selects a conversation when the URL has no conversation id", async () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    mockConversationPage([first])

    await store.getState().loadMoreConversations("ws-1")

    expect(store.getState().conversations).toEqual([first])
    expect(store.getState().activeConversationId).toBeNull()
  })

  test("loadMoreConversations keeps the current selection on a filter reload", async () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    store.setState({ activeConversationId: "conv-open" })
    mockConversationPage([first])

    await store.getState().loadMoreConversations("ws-1")

    expect(store.getState().activeConversationId).toBe("conv-open")
  })

  test("initActiveConversationFromUrl waits for the first page before fetching a URL conversation", async () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const deepLinked = makeConversation(
      "conv-deep-link",
      new Date("2026-01-01T01:00:00Z"),
    )
    type PageResponse = {
      data: TestConversation[]
      nextCursor: string | null
    }
    let resolvePage: (value: PageResponse) => void = () => {
      throw new Error("Page resolver was not initialized")
    }
    const pageResponse = new Promise<PageResponse>((resolve) => {
      resolvePage = resolve
    })
    setConversationUrl("conv-deep-link")
    mockListConversationsByPOSTAuthenticatedAPI.mockReturnValue(pageResponse)

    const loadPromise = store.getState().loadMoreConversations("ws-1")
    const bootstrapPromise = store
      .getState()
      .initActiveConversationFromUrl("ws-1")
    resolvePage({ data: [first, deepLinked], nextCursor: null })
    await Promise.all([loadPromise, bootstrapPromise])

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().activeConversationId).toBe("conv-deep-link")
    expect(store.getState().conversations).toEqual([deepLinked, first])
  })

  test("initActiveConversationFromUrl continues when the first page request fails", async () => {
    const store = createChatStore()
    const deepLinked = makeConversation(
      "conv-deep-link",
      new Date("2026-01-01T01:00:00Z"),
    )
    setConversationUrl("conv-deep-link")
    mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValueOnce(
      new Error("list failed"),
    )
    mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: deepLinked })

    const loadPromise = expect(
      store.getState().loadMoreConversations("ws-1"),
    ).rejects.toThrow("list failed")
    const bootstrapPromise = store
      .getState()
      .initActiveConversationFromUrl("ws-1")

    await Promise.all([loadPromise, bootstrapPromise])

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-deep-link",
    })
    expect(store.getState().activeConversationId).toBe("conv-deep-link")
    expect(store.getState().isLoadingConversation).toBe(false)
    expect(store.getState().isBootstrappingUrlConversation).toBe(false)
  })

  test("loadMoreConversations keeps a conversation prepended while the page request was in flight", async () => {
    const store = createChatStore()
    const deepLinked = makeConversation(
      "conv-deep-link",
      new Date("2026-01-02T00:00:00Z"),
    )
    const firstPageItem = makeConversation(
      "conv-page-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    type PageResponse = {
      data: TestConversation[]
      nextCursor: string | null
    }
    let resolvePage: (value: PageResponse) => void = () => {
      throw new Error("Page resolver was not initialized")
    }
    const pageResponse = new Promise<PageResponse>((resolve) => {
      resolvePage = resolve
    })
    mockListConversationsByPOSTAuthenticatedAPI.mockReturnValue(pageResponse)

    const loadPromise = store.getState().loadMoreConversations("ws-1")
    store.getState().prependConversation(deepLinked as never)
    resolvePage({ data: [firstPageItem], nextCursor: null })
    await loadPromise

    expect(store.getState().conversations.map((c) => c.id)).toEqual([
      "conv-deep-link",
      "conv-page-1",
    ])
  })

  describe("conversation list requests across a filter change", () => {
    type Page = { data: TestConversation[]; nextCursor: string | null }
    const deferPages = (count: number) => {
      const pages = Array.from({ length: count }, () =>
        Promise.withResolvers<Page>(),
      )
      for (const page of pages) {
        mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
          () => page.promise,
        )
      }
      return pages
    }
    const stamp = new Date("2026-01-01T00:00:00Z")

    test("a first page that answers after a filter change never commits", async () => {
      const store = createChatStore()
      const [stale, fresh] = deferPages(2)

      const staleLoad = store.getState().loadMoreConversations("ws-1")
      store.getState().setFilters({ channel: "whatsapp" })
      const freshLoad = store.getState().loadMoreConversations("ws-1")
      stale.resolve({
        data: [makeConversation("conv-stale", stamp)],
        nextCursor: "stale-cursor",
      })
      fresh.resolve({
        data: [makeConversation("conv-fresh", stamp)],
        nextCursor: null,
      })
      await Promise.all([staleLoad, freshLoad])

      expect(store.getState().conversations.map((c) => c.id)).toEqual([
        "conv-fresh",
      ])
      expect(store.getState().nextCursorConversation).toBeNull()
      expect(store.getState().isLoadingConversation).toBe(false)
    })

    test("a filter change aborts the in-flight request and releases the loading flags", async () => {
      const store = createChatStore()
      let signal: AbortSignal | undefined
      mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
        (_input: unknown, options: { signal: AbortSignal }) => {
          signal = options.signal
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            )
          })
        },
      )

      const load = store.getState().loadMoreConversations("ws-1")
      expect(store.getState().isLoadingConversation).toBe(true)
      store.getState().setFilters({ channel: "whatsapp" })

      await expect(load).resolves.toBeUndefined()
      expect(signal?.aborted).toBe(true)
      expect(store.getState().isLoadingConversation).toBe(false)
      expect(store.getState().isFirstLoadConversation).toBe(true)
    })

    test("setFilters swaps the filters and empties the list in one update", () => {
      const store = createChatStore()
      store.setState({
        isFirstLoadConversation: false,
        conversations: [makeConversation("conv-1", stamp)] as never,
        nextCursorConversation: "cursor-1",
      })
      const snapshots: {
        filters: unknown
        rows: number
        cursor: string | null
      }[] = []
      store.subscribe((state) =>
        snapshots.push({
          filters: state.filters,
          rows: state.conversations.length,
          cursor: state.nextCursorConversation,
        }),
      )

      store.getState().setFilters({ channel: "whatsapp" })

      expect(snapshots).toEqual([
        { filters: { channel: "whatsapp" }, rows: 0, cursor: null },
      ])
    })

    test("a load-more started before a filter change cannot append to the new list", async () => {
      const store = createChatStore()
      store.setState({
        isFirstLoadConversation: false,
        conversations: [makeConversation("conv-1", stamp)] as never,
        nextCursorConversation: "cursor-1",
      })
      const [staleMore, fresh] = deferPages(2)

      const staleLoad = store.getState().loadMoreConversations("ws-1")
      store.getState().setFilters({ channel: "whatsapp" })
      const freshLoad = store.getState().loadMoreConversations("ws-1")
      fresh.resolve({
        data: [makeConversation("conv-fresh", stamp)],
        nextCursor: null,
      })
      await freshLoad
      staleMore.resolve({
        data: [makeConversation("conv-old-page-2", stamp)],
        nextCursor: "old-cursor-2",
      })
      await staleLoad

      expect(
        mockListConversationsByPOSTAuthenticatedAPI.mock.calls.map(
          ([input]) => input.cursor,
        ),
      ).toEqual(["cursor-1", ""])
      expect(store.getState().conversations.map((c) => c.id)).toEqual([
        "conv-fresh",
      ])
      expect(store.getState().nextCursorConversation).toBeNull()
    })

    test("resetState aborts an in-flight load-more and its response does not commit", async () => {
      const store = createChatStore()
      const [stale] = deferPages(1)

      const load = store.getState().loadMoreConversations("ws-1")
      store.getState().resetState()
      stale.resolve({
        data: [makeConversation("conv-stale", stamp)],
        nextCursor: "stale-cursor",
      })
      await load

      expect(store.getState().conversations).toEqual([])
      expect(store.getState().nextCursorConversation).toBeNull()
      expect(store.getState().isLoadingConversation).toBe(false)
    })

    test("the 30 s timeout rejects and releases the loading flags", async () => {
      vi.useFakeTimers()
      try {
        const store = createChatStore()
        mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
          (_input: unknown, options: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () =>
                reject(new DOMException("timed out", "AbortError")),
              )
            }),
        )

        const load = store.getState().loadMoreConversations("ws-1")
        const rejection = expect(load).rejects.toThrow("timed out")
        await vi.advanceTimersByTimeAsync(30_000)
        await rejection

        expect(store.getState().isLoadingConversation).toBe(false)
        expect(store.getState().isFirstLoadConversation).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    test("the timeout timer is cleared once the request completes", async () => {
      vi.useFakeTimers()
      try {
        const store = createChatStore()
        mockConversationPage([makeConversation("conv-1", stamp)])

        await store.getState().loadMoreConversations("ws-1")

        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })

    describe("the failure of a list page", () => {
      test("a real failure is stored as a serialisable shape in the update that releases the loading flag", async () => {
        const store = createChatStore()
        mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValueOnce(
          new ORPCError("BAD_REQUEST", {
            status: 422,
            message: "tagIds: unknown tag ids",
          }),
        )
        const snapshots: { loading: boolean; failure: unknown }[] = []
        store.subscribe((state) =>
          snapshots.push({
            loading: state.isLoadingConversation,
            failure: state.conversationListFailure,
          }),
        )

        await expect(
          store.getState().loadMoreConversations("ws-1"),
        ).rejects.toBeInstanceOf(ORPCError)

        const failure = {
          isRetryable: false,
          filterLabelKey: "inboxFilters.filterBy.tagsInclude",
        }
        expect(store.getState().conversationListFailure).toEqual(failure)
        // No update shows the flag released without the failure.
        expect(snapshots).toEqual([
          { loading: true, failure: null },
          { loading: false, failure },
        ])
      })

      test("a request a reset superseded does not set it", async () => {
        const store = createChatStore()
        mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
          (_input: unknown, options: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () =>
                reject(new DOMException("aborted", "AbortError")),
              )
            }),
        )

        const load = store.getState().loadMoreConversations("ws-1")
        store.getState().setFilters({ channel: "whatsapp" })

        await expect(load).resolves.toBeUndefined()
        expect(store.getState().conversationListFailure).toBeNull()
      })

      test("every reset clears it", async () => {
        const store = createChatStore()
        const fail = async () => {
          mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValueOnce(
            new Error("boom"),
          )
          await store
            .getState()
            .loadMoreConversations("ws-1")
            .catch(() => undefined)
          expect(store.getState().conversationListFailure).not.toBeNull()
        }

        await fail()
        store.getState().resetState()
        expect(store.getState().conversationListFailure).toBeNull()

        await fail()
        store.getState().setFilters({ channel: "whatsapp" })
        expect(store.getState().conversationListFailure).toBeNull()
      })

      test("a later success clears it", async () => {
        const store = createChatStore()
        store.setState({
          isFirstLoadConversation: false,
          nextCursorConversation: "cursor-1",
        })
        mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValueOnce(
          new Error("boom"),
        )
        await store
          .getState()
          .loadMoreConversations("ws-1")
          .catch(() => undefined)
        expect(store.getState().conversationListFailure).toEqual({
          isRetryable: true,
          filterLabelKey: null,
        })

        mockConversationPage([makeConversation("conv-1", stamp)], "cursor-2")
        const retry = store.getState().loadMoreConversations("ws-1")
        expect(store.getState().conversationListFailure).toBeNull()
        await retry

        expect(store.getState().conversationListFailure).toBeNull()
        expect(store.getState().nextCursorConversation).toBe("cursor-2")
      })
    })

    test("a head refresh started before resetState cannot commit into the reset list", async () => {
      const store = createChatStore()
      const head = Promise.withResolvers<Page>()
      mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
        () => head.promise,
      )

      store.getState().scheduleConversationHeadRefresh("ws-1")
      store.getState().resetState()
      head.resolve({
        data: [makeConversation("conv-head", stamp)],
        nextCursor: null,
      })
      await head.promise
      await Promise.resolve()

      expect(store.getState().conversations).toEqual([])
    })

    test("a filter change aborts the in-flight head refresh and lets a new one start", async () => {
      const store = createChatStore()
      let signal: AbortSignal | undefined
      mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
        (_input: unknown, options: { signal: AbortSignal }) => {
          signal = options.signal
          return new Promise(() => undefined)
        },
      )
      store.getState().scheduleConversationHeadRefresh("ws-1")
      store.getState().setFilters({ channel: "whatsapp" })
      expect(signal?.aborted).toBe(true)

      mockConversationPage([makeConversation("conv-new", stamp)])
      vi.useFakeTimers()
      try {
        vi.setSystemTime(Date.now() + 60_000)
        store.getState().scheduleConversationHeadRefresh("ws-1")
      } finally {
        vi.useRealTimers()
      }

      await vi.waitFor(() =>
        expect(store.getState().conversations.map((c) => c.id)).toEqual([
          "conv-new",
        ]),
      )
    })
  })

  test("handleNewMessages moves an existing conversation to the top and refreshes lastActivityAt", async () => {
    const store = createChatStore()
    const oldFirst = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const target = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    const originalList = [oldFirst, target]
    store.setState({ conversations: originalList as never })

    const message = makeMessage("conv-2", new Date("2026-01-02T00:00:00Z"))
    await store.getState().handleNewMessages([message as never])

    const conversations = store.getState().conversations
    expect(conversations).not.toBe(originalList)
    expect(conversations.map((c) => c.id)).toEqual(["conv-2", "conv-1"])
    expect(conversations[0].messages).toEqual([message])
    expect(conversations[0].lastActivityAt).toBe(message.createdAt)
    expect(conversations[1]).toBe(oldFirst)
  })

  test("handleNewMessages reopens an archived conversation only for a contact message newer than the archive", async () => {
    const store = createChatStore()
    const archivedAt = new Date("2026-01-02T00:00:00Z")
    const archived = {
      ...makeConversation("conv-1", new Date("2026-01-01T00:00:00Z")),
      archivedAt,
    }
    store.setState({
      conversations: [archived] as never,
      activeConversationId: "conv-1",
    })

    await store
      .getState()
      .handleNewMessages([
        makeOutgoingMessage(
          "conv-1",
          new Date("2026-01-03T00:00:00Z"),
          "user",
        ) as never,
        makeMessage("conv-1", new Date("2026-01-01T12:00:00Z")) as never,
      ])
    expect(store.getState().conversations[0].archivedAt).toEqual(archivedAt)

    await store
      .getState()
      .handleNewMessages([
        makeMessage(
          "conv-1",
          new Date("2026-01-04T00:00:00Z"),
          "msg-new",
        ) as never,
      ])
    const [row] = store.getState().conversations
    expect(row.archivedAt).toBeNull()
    expect(store.getState().activeConversationId).toBe("conv-1")
  })

  test("handleNewMessages refreshes the filtered head and inserts only new conversation ids", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const duplicate = {
      ...existing,
      lastActivityAt: new Date("2026-01-03T00:00:00Z"),
    }
    const fetched = makeConversation(
      "conv-new",
      new Date("2026-01-01T02:00:00Z"),
    )
    store.setState({
      conversations: [existing] as never,
      filters: { channel: "whatsapp" },
    })
    mockConversationPage([fetched, duplicate])

    const message = makeMessage("conv-new", new Date("2026-01-02T00:00:00Z"))
    store.getState().handleNewMessages([message as never])

    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        1,
      ),
    )
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
    expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        perPage: 20,
        cursor: "",
        channel: "whatsapp",
      }),
      expect.any(Object),
    )
    expect(store.getState().conversations).toEqual([fetched, existing])
  })

  test("missing conversation updates schedule one trailing head refresh at the end of the throttle window", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    try {
      const store = createChatStore()
      mockConversationPage([])

      store
        .getState()
        .handleNewMessages([
          makeMessage("conv-new-1", new Date("2026-01-02T00:00:00Z")) as never,
        ])
      await vi.advanceTimersByTimeAsync(0)

      store
        .getState()
        .handleNewMessages([
          makeMessage("conv-new-2", new Date("2026-01-02T00:00:01Z")) as never,
        ])
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        1,
      )

      await vi.advanceTimersByTimeAsync(5000)

      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        2,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  test("missing conversation updates defer head refresh until the tab becomes visible", async () => {
    const visibilitySpy = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden")
    const store = createChatStore()
    mockConversationPage([])

    store
      .getState()
      .handleNewMessages([
        makeMessage("conv-new", new Date("2026-01-02T00:00:00Z")) as never,
      ])
    expect(mockListConversationsByPOSTAuthenticatedAPI).not.toHaveBeenCalled()

    visibilitySpy.mockReturnValue("visible")
    store.getState().resumeConversationHeadRefresh("ws-1")

    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        1,
      ),
    )
    visibilitySpy.mockRestore()
  })

  test("head refresh discards a response when filters change while it is in flight", async () => {
    const store = createChatStore()
    const pageResponse = Promise.withResolvers<{ data: TestConversation[] }>()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
      () => pageResponse.promise,
    )

    store.getState().scheduleConversationHeadRefresh("ws-1")
    store.getState().setFilters({ channel: "whatsapp" })
    pageResponse.resolve({ data: [makeConversation("conv-new", new Date())] })

    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        1,
      ),
    )
    expect(store.getState().conversations).toEqual([])
  })

  test("head refresh failures are logged without rejecting message handling", async () => {
    const store = createChatStore()
    const error = new Error("refresh failed")
    mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValue(error)

    store
      .getState()
      .handleNewMessages([
        makeMessage("conv-new", new Date("2026-01-02T00:00:00Z")) as never,
      ])

    await vi.waitFor(() =>
      expect(loggerWarnMock).toHaveBeenCalledWith(
        { err: error, workspaceId: "ws-1" },
        expect.stringContaining("failed to refresh conversation head"),
      ),
    )
  })

  test("updateConversations does not publish state for unmatched ids", () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({ conversations: [existing] as never })
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.getState().updateConversations(["conv-missing"], {
      assignedUserId: "user-1",
    })

    expect(listener).not.toHaveBeenCalled()
    expect(store.getState().conversations).toEqual([existing])
    unsubscribe()
  })

  test("moves a background conversation with a new message above the active row", async () => {
    const store = createChatStore()
    const active = makeConversation(
      "conv-active",
      new Date("2026-01-01T02:00:00Z"),
    )
    const background = makeConversation(
      "conv-background",
      new Date("2026-01-01T00:00:00Z"),
    )
    const other = makeConversation(
      "conv-other",
      new Date("2026-01-01T01:00:00Z"),
    )
    store.setState({
      activeConversationId: active.id,
      conversations: [active, other, background] as never,
    })

    await store
      .getState()
      .handleNewMessages([
        makeMessage(background.id, new Date("2026-01-03T00:00:00Z")) as never,
      ])

    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      background.id,
      active.id,
      other.id,
    ])
  })

  test("moves the active conversation to index zero when it receives a message", async () => {
    const store = createChatStore()
    const active = makeConversation(
      "conv-active",
      new Date("2026-01-01T00:00:00Z"),
    )
    const other = makeConversation(
      "conv-other",
      new Date("2026-01-01T01:00:00Z"),
    )
    store.setState({
      activeConversationId: active.id,
      conversations: [other, active] as never,
    })

    await store
      .getState()
      .handleNewMessages([
        makeMessage(active.id, new Date("2026-01-03T00:00:00Z")) as never,
      ])

    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      active.id,
      other.id,
    ])
  })

  test("moves a conversation with a new message to index zero when none is active", async () => {
    const store = createChatStore()
    const first = makeConversation(
      "conv-first",
      new Date("2026-01-01T01:00:00Z"),
    )
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({ conversations: [first, target] as never })

    await store
      .getState()
      .handleNewMessages([
        makeMessage(target.id, new Date("2026-01-03T00:00:00Z")) as never,
      ])

    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      target.id,
      first.id,
    ])
  })

  test("updateConversation merges partial data without touching other conversations", () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const second = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    store.setState({ conversations: [first, second] as never })

    store.getState().updateConversation("conv-2", {
      agentLastReadAt: new Date("2026-01-02T00:00:00Z"),
    })

    const conversations = store.getState().conversations
    expect(conversations[0]).toBe(first)
    expect(conversations[1]).toEqual({
      ...second,
      agentLastReadAt: new Date("2026-01-02T00:00:00Z"),
    })
  })

  test("bubbleConversationToTop moves an already-loaded conversation to the front without touching lastActivityAt or the cursor", async () => {
    const store = createChatStore()
    const oldFirst = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const target = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    store.setState({
      conversations: [oldFirst, target] as never,
      nextCursorConversation: "cursor-abc",
    })

    await store.getState().bubbleConversationToTop("ws-1", "conv-2")

    const state = store.getState()
    expect(state.conversations.map((c) => c.id)).toEqual(["conv-2", "conv-1"])
    // Unlike handleNewMessages, this is a purely visual reorder:
    // no fabricated `lastActivityAt` and no message payload attached.
    expect(state.conversations[0].lastActivityAt).toEqual(target.lastActivityAt)
    expect(state.conversations[0].messages).toEqual(target.messages)
    // The server keyset cursor must never be touched by an in-memory reorder.
    expect(state.nextCursorConversation).toBe("cursor-abc")
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("bubbleConversationToTop fetches and prepends a conversation that isn't loaded client-side", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const fetched = makeConversation(
      "conv-new",
      new Date("2026-01-01T02:00:00Z"),
    )
    store.setState({ conversations: [existing] as never })
    mockFindConversationAuthenticatedAPI.mockResolvedValue({ data: fetched })

    await store.getState().bubbleConversationToTop("ws-1", "conv-new")

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "conv-new",
    })
    expect(store.getState().conversations).toEqual([fetched, existing])
  })

  test("bubbles a background conversation above the active row", async () => {
    const store = createChatStore()
    const active = makeConversation(
      "conv-active",
      new Date("2026-01-01T02:00:00Z"),
    )
    const target = makeConversation(
      "conv-target",
      new Date("2026-01-01T00:00:00Z"),
    )
    const other = makeConversation(
      "conv-other",
      new Date("2026-01-01T01:00:00Z"),
    )
    store.setState({
      activeConversationId: active.id,
      conversations: [active, other, target] as never,
    })

    await store.getState().bubbleConversationToTop("ws-1", target.id)

    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      target.id,
      active.id,
      other.id,
    ])
  })

  test("bubbleConversationToTop is a silent no-op when the conversation cannot be fetched (e.g. filtered out)", async () => {
    const store = createChatStore()
    const existing = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    store.setState({ conversations: [existing] as never })
    mockFindConversationAuthenticatedAPI.mockRejectedValue(
      new Error("not found"),
    )

    await expect(
      store.getState().bubbleConversationToTop("ws-1", "conv-missing"),
    ).resolves.toBeUndefined()
    expect(store.getState().conversations).toEqual([existing])
    // The failure is logged (not silently swallowed), even
    // though it never surfaces as a toast.
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-missing" }),
      expect.any(String),
    )
  })

  test("appendMessage changes only the thread and leaves conversation-list work to its caller", () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const second = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    store.setState({ conversations: [first, second] as never })
    const originalConversations = store.getState().conversations
    const message = makeMessage("conv-2", new Date("2026-01-02T00:00:00Z"))

    store.getState().appendMessage(message as never)

    expect(store.getState().messages).toEqual([message])
    expect(store.getState().conversations).toBe(originalConversations)
  })

  test("an optimistic send moves its conversation to the top when the composer updates the list", () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const second = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    const message = makeMessage("conv-2", new Date("2026-01-02T00:00:00Z"))
    store.setState({ conversations: [first, second] as never })

    store.getState().appendMessage(message as never)
    store.getState().updateConversationViaMessage(message as never)

    expect(store.getState().conversations.map((item) => item.id)).toEqual([
      "conv-2",
      "conv-1",
    ])
    expect(store.getState().conversations[0]?.messages).toEqual([message])
  })
  test("handleNewMessages applies patch, read state, and move-to-top in one state update", () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const target = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    store.setState({ conversations: [first, target] as never })
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    const message = makeOutgoingMessage(
      "conv-2",
      new Date("2026-01-02T00:00:00Z"),
      "user",
    )

    store.getState().handleNewMessages([message as never])

    expect(listener).toHaveBeenCalledTimes(1)
    const [updatedConversation] = store.getState().conversations
    expect(updatedConversation?.id).toBe("conv-2")
    expect(updatedConversation?.messages).toEqual([message])
    expect(updatedConversation?.lastActivityAt).toBe(message.createdAt)
    expect(updatedConversation?.agentLastReadAt).toEqual(
      updatedConversation?.adminRepliedAt,
    )
    unsubscribe()
  })

  test("handleNewMessages commits a realtime frame once", () => {
    const store = createChatStore()
    const first = makeConversation("conv-1", new Date("2026-01-01T00:00:00Z"))
    const second = makeConversation("conv-2", new Date("2026-01-01T01:00:00Z"))
    store.setState({ conversations: [first, second] as never })
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store
      .getState()
      .handleNewMessages([
        makeMessage("conv-1", new Date("2026-01-02T00:00:00Z")) as never,
        makeMessage("conv-2", new Date("2026-01-02T00:01:00Z")) as never,
      ])

    expect(listener).toHaveBeenCalledTimes(1)
    expect(
      store.getState().conversations.map((conversation) => conversation.id),
    ).toEqual(["conv-2", "conv-1"])
    unsubscribe()
  })

  describe("edit and unsend keep the conversation list preview in step", () => {
    const withPreview = (conversationId: string, previewId: string) => ({
      ...makeConversation(conversationId, new Date("2026-01-01T00:00:00Z")),
      messages: [
        {
          ...makeMessage(
            conversationId,
            new Date("2026-01-01T00:00:00Z"),
            previewId,
          ),
          text: "original",
          deletedAt: null,
        },
      ],
    })

    const seed = () => {
      const store = createChatStore()
      store.setState({
        conversations: [
          withPreview("conv-1", "msg-last"),
          withPreview("conv-2", "msg-other"),
        ] as never,
        activeConversationId: "conv-1",
        messages: [
          {
            ...makeMessage(
              "conv-1",
              new Date("2026-01-01T00:00:00Z"),
              "msg-last",
            ),
            text: "original",
            deletedAt: null,
          },
        ] as never,
      })
      return store
    }

    const previewOf = (
      store: ReturnType<typeof createChatStore>,
      conversationId: string,
    ) =>
      store
        .getState()
        .conversations.find(
          (conversation) => conversation.id === conversationId,
        )?.messages[0]

    test("an edit changes the preview text as well as the open timeline", () => {
      const store = seed()

      store.getState().updateMessageText("msg-last", "edited", {
        newAttachmentPath: null,
        removedAttachment: false,
      })

      expect(store.getState().messages[0]?.text).toBe("edited")
      expect(previewOf(store, "conv-1")?.text).toBe("edited")
    })

    test("an edit changes the preview of a conversation that is not open", () => {
      const store = seed()

      store.getState().updateMessageText("msg-other", "edited elsewhere", {
        newAttachmentPath: null,
        removedAttachment: false,
      })

      expect(previewOf(store, "conv-2")?.text).toBe("edited elsewhere")
      expect(store.getState().messages[0]?.text).toBe("original")
    })

    test("an unsend marks the preview deleted as well as the open timeline", () => {
      const store = seed()

      store.getState().markMessagesDeleted(["msg-last"])

      expect(store.getState().messages[0]?.deletedAt).toBeInstanceOf(Date)
      expect(previewOf(store, "conv-1")?.deletedAt).toBeInstanceOf(Date)
    })

    test("restoring a message whose unsend failed clears the preview mark as well", () => {
      const store = seed()
      store.getState().markMessagesDeleted(["msg-last"])

      store.getState().markMessagesRestored(["msg-last"])

      expect(store.getState().messages[0]?.deletedAt).toBeNull()
      expect(previewOf(store, "conv-1")?.deletedAt).toBeNull()
    })

    test("an edit or unsend of a message that is not a preview leaves the previews alone", () => {
      const store = seed()
      const before = store.getState().conversations

      store.getState().updateMessageText("msg-older", "edited", {
        newAttachmentPath: null,
        removedAttachment: false,
      })
      store.getState().markMessagesDeleted(["msg-older"])

      expect(store.getState().conversations).toBe(before)
    })

    test("only the matching preview changes, the other conversations keep their reference", () => {
      const store = seed()
      const untouched = previewOf(store, "conv-2")

      store.getState().markMessagesDeleted(["msg-last"])

      expect(previewOf(store, "conv-2")).toBe(untouched)
    })
  })

  describe("removeMessages drops messages the server removed for good", () => {
    const preview = (conversationId: string, previewId: string) => ({
      ...makeConversation(conversationId, new Date("2026-01-01T00:00:00Z")),
      messages: [
        makeMessage(
          conversationId,
          new Date("2026-01-01T00:02:00Z"),
          previewId,
        ),
      ],
    })

    const seed = () => {
      const store = createChatStore()
      store.setState({
        conversations: [
          preview("conv-1", "msg-failed"),
          preview("conv-2", "msg-failed-elsewhere"),
        ] as never,
        activeConversationId: "conv-1",
        messages: [
          makeMessage("conv-1", new Date("2026-01-01T00:00:00Z"), "msg-older"),
          makeMessage("conv-1", new Date("2026-01-01T00:01:00Z"), "msg-kept"),
          makeMessage("conv-1", new Date("2026-01-01T00:02:00Z"), "msg-failed"),
        ] as never,
      })
      return store
    }

    const previewIdOf = (
      store: ReturnType<typeof createChatStore>,
      conversationId: string,
    ) =>
      (
        store
          .getState()
          .conversations.find(
            (conversation) => conversation.id === conversationId,
          )?.messages[0] as { id: string } | undefined
      )?.id

    test("takes the message out of the open timeline, with no placeholder", () => {
      const store = seed()

      store.getState().removeMessages(["msg-failed"])

      expect(store.getState().messages.map((message) => message.id)).toEqual([
        "msg-older",
        "msg-kept",
      ])
    })

    test("the open conversation's preview falls back to its last remaining message", () => {
      const store = seed()

      store.getState().removeMessages(["msg-failed"])

      expect(previewIdOf(store, "conv-1")).toBe("msg-kept")
    })

    test("a conversation that is not open keeps its preview until reloaded", () => {
      const store = seed()

      store.getState().removeMessages(["msg-failed-elsewhere"])

      expect(previewIdOf(store, "conv-2")).toBe("msg-failed-elsewhere")
      expect(store.getState().messages).toHaveLength(3)
    })

    test("keeps the state reference when no loaded message matches", () => {
      const store = seed()
      const before = store.getState()

      store.getState().removeMessages(["missing"])

      expect(store.getState()).toBe(before)
    })
  })

  test("keeps the state reference for unmatched realtime mutations", () => {
    const store = createChatStore()
    const before = store.getState()

    store.getState().updateMessageContentAttributes("missing", {})
    store.getState().markMessagesDeleted(["missing"])
    store.getState().markMessageFailed("missing", "client", "error")
    store.getState().assignMessageCommentId("missing", "comment")
    store.getState().updateMessageText("missing", "updated", {
      newAttachmentPath: null,
      removedAttachment: false,
    })
    store
      .getState()
      .applyAgentLastReadAt(["missing"], new Date("2026-01-01T00:00:00Z"))

    expect(store.getState()).toBe(before)
  })

  test("handleNewMessages directly appends a relation-compatible realtime message when no optimistic client id matches", () => {
    const store = createChatStore()
    const conversation = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const message = {
      ...makeMessage("conv-1", new Date("2026-01-02T00:00:00Z")),
      clientId: "client-from-another-tab",
    }
    store.setState({
      conversations: [conversation] as never,
      activeConversationId: "conv-1",
    })

    store.getState().handleNewMessages([message as never])

    expect(store.getState().messages).toEqual([message])
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("keeps distinct server messages when rapid sends share an optimistic client id", () => {
    const store = createChatStore()
    const conversation = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const optimistic = {
      ...makeMessage("conv-1", new Date("2026-01-02T00:00:00Z"), "optimistic"),
      clientId: "client-a",
      contactInboxId: "",
    }
    const serverMessages = ["message-1", "message-2", "message-3"].map(
      (id, index) => ({
        ...makeMessage("conv-1", new Date(`2026-01-02T00:00:0${index}Z`), id),
        clientId: "client-a",
        contactInboxId: "inbox-1",
      }),
    )
    store.setState({
      conversations: [conversation] as never,
      activeConversationId: "conv-1",
      messages: [optimistic] as never,
    })

    store.getState().handleNewMessages(serverMessages as never)

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-1",
      "message-2",
      "message-3",
    ])
  })

  test("keeps distinct server messages when repeated client ids arrive in separate batches", () => {
    const store = createChatStore()
    const conversation = makeConversation(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
    )
    const optimistic = {
      ...makeMessage("conv-1", new Date("2026-01-02T00:00:00Z"), "optimistic"),
      clientId: "client-a",
      contactInboxId: "",
    }
    const serverMessages = ["message-1", "message-2", "message-3"].map(
      (id, index) => ({
        ...makeMessage("conv-1", new Date(`2026-01-02T00:00:0${index}Z`), id),
        clientId: "client-a",
        contactInboxId: "inbox-1",
      }),
    )
    store.setState({
      conversations: [conversation] as never,
      activeConversationId: "conv-1",
      messages: [optimistic] as never,
    })

    for (const message of serverMessages) {
      store.getState().handleNewMessages([message] as never)
    }

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-1",
      "message-2",
      "message-3",
    ])
  })

  test("updates an active thread before its conversation reaches the sidebar", () => {
    const store = createChatStore()
    const message = makeMessage(
      "conv-not-yet-listed",
      new Date("2026-01-02T00:00:00Z"),
    )
    store.setState({ activeConversationId: "conv-not-yet-listed" })

    store.getState().handleNewMessages([message as never])

    expect(store.getState().messages).toEqual([message])
  })
})

describe("chat store realtime agent read timestamps", () => {
  const currentReadAt = new Date("2026-09-23T10:00:00Z")

  test("ignores an older timestamp", () => {
    const store = createChatStore()
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", currentReadAt),
          agentLastReadAt: currentReadAt,
        },
      ] as never,
    })

    store
      .getState()
      .applyAgentLastReadAt(["conv-1"], new Date("2026-09-23T09:00:00Z"))

    expect(store.getState().conversations[0]?.agentLastReadAt).toEqual(
      currentReadAt,
    )
  })

  test("applies a newer timestamp", () => {
    const store = createChatStore()
    const newerReadAt = new Date("2026-09-23T11:00:00Z")
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", currentReadAt),
          agentLastReadAt: currentReadAt,
        },
      ] as never,
    })

    store.getState().applyAgentLastReadAt(["conv-1"], newerReadAt)

    expect(store.getState().conversations[0]?.agentLastReadAt).toEqual(
      newerReadAt,
    )
  })

  test("applies a timestamp to multiple known conversations and ignores unknown ids", () => {
    const store = createChatStore()
    const incomingReadAt = new Date("2026-09-23T11:00:00Z")
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", currentReadAt),
          agentLastReadAt: null,
        },
        {
          ...makeConversation("conv-2", currentReadAt),
          agentLastReadAt: currentReadAt,
        },
      ] as never,
    })

    store
      .getState()
      .applyAgentLastReadAt(
        ["conv-1", "conv-missing", "conv-2"],
        incomingReadAt,
      )

    expect(
      store.getState().conversations.map((item) => item.agentLastReadAt),
    ).toEqual([incomingReadAt, incomingReadAt])
  })

  test("ignores an invalid timestamp", () => {
    const store = createChatStore()
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", currentReadAt),
          agentLastReadAt: null,
        },
      ] as never,
    })

    store.getState().applyAgentLastReadAt(["conv-1"], new Date("invalid"))

    expect(store.getState().conversations[0]?.agentLastReadAt).toBeNull()
  })
})

describe("chat store handleNewMessages read state", () => {
  const AGENT_LAST_READ_AT = new Date("2026-01-01T00:00:00Z")

  const makeUnreadStore = (activeConversationId: string | null = null) => {
    const store = createChatStore()
    const conversation = {
      ...makeConversation("conv-1", new Date("2026-01-01T01:00:00Z")),
      agentLastReadAt: AGENT_LAST_READ_AT,
      adminRepliedAt: null,
    }
    store.setState({
      conversations: [conversation] as never,
      activeConversationId,
    })
    return store
  }

  const readStateOf = (store: ReturnType<typeof createChatStore>) => {
    const conversation = store
      .getState()
      .conversations.find((c) => c.id === "conv-1") as TestConversation
    return {
      agentLastReadAt: conversation.agentLastReadAt,
      adminRepliedAt: conversation.adminRepliedAt,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setConversationUrl(null)
  })

  test.each([
    "bot",
    "system",
  ] as const)("a %s outgoing message leaves the conversation unread", async (senderType) => {
    const store = makeUnreadStore()

    await store
      .getState()
      .handleNewMessages([
        makeOutgoingMessage(
          "conv-1",
          new Date("2026-01-01T02:00:00Z"),
          senderType,
        ) as never,
      ])

    expect(readStateOf(store)).toEqual({
      agentLastReadAt: AGENT_LAST_READ_AT,
      adminRepliedAt: null,
    })
  })

  test.each([
    "user",
    "api",
  ] as const)("a %s outgoing message marks the conversation read and replied", async (senderType) => {
    const store = makeUnreadStore()

    await store
      .getState()
      .handleNewMessages([
        makeOutgoingMessage(
          "conv-1",
          new Date("2026-01-01T02:00:00Z"),
          senderType,
        ) as never,
      ])

    // The server stamps agentLastReadAt with the message's own timestamp, so
    // the client mirrors it instead of the wall clock: a delayed outgoing
    // event must not out-date a newer customer message.
    expect(readStateOf(store)).toEqual({
      agentLastReadAt: new Date("2026-01-01T02:00:00Z"),
      adminRepliedAt: new Date("2026-01-01T02:00:00Z"),
    })
  })

  // Realtime events are not ordered: an agent reply created at 02:00 can be
  // delivered after a customer message from 03:00. It must not pull the read
  // cursor or the activity marker back and hide that newer message.
  test("an out-of-order agent reply never regresses read state or activity", async () => {
    const store = createChatStore()
    const newerActivityAt = new Date("2026-01-01T03:00:00Z")
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", newerActivityAt),
          agentLastReadAt: newerActivityAt,
          adminRepliedAt: null,
        },
      ] as never,
      activeConversationId: null,
    })

    await store
      .getState()
      .handleNewMessages([
        makeOutgoingMessage(
          "conv-1",
          new Date("2026-01-01T02:00:00Z"),
          "user",
        ) as never,
      ])

    const conversation = store
      .getState()
      .conversations.find((c) => c.id === "conv-1") as TestConversation
    expect(conversation.agentLastReadAt).toEqual(newerActivityAt)
    expect(conversation.lastActivityAt).toEqual(newerActivityAt)
  })

  test("a channel echo (senderType user, no senderId) leaves the conversation unread", async () => {
    const store = makeUnreadStore()

    await store
      .getState()
      .handleNewMessages([
        makeOutgoingMessage(
          "conv-1",
          new Date("2026-01-01T02:00:00Z"),
          "user",
          null,
        ) as never,
      ])

    expect(readStateOf(store)).toEqual({
      agentLastReadAt: AGENT_LAST_READ_AT,
      adminRepliedAt: null,
    })
  })

  test("an incoming message on the open conversation leaves it unread", async () => {
    const store = makeUnreadStore("conv-1")

    await store
      .getState()
      .handleNewMessages([
        makeMessage("conv-1", new Date("2026-01-01T02:00:00Z")) as never,
      ])

    expect(readStateOf(store)).toEqual({
      agentLastReadAt: AGENT_LAST_READ_AT,
      adminRepliedAt: null,
    })
  })

  test("an incoming message on a background conversation stays unread", async () => {
    const store = makeUnreadStore("conv-other")

    await store
      .getState()
      .handleNewMessages([
        makeMessage("conv-1", new Date("2026-01-01T02:00:00Z")) as never,
      ])

    expect(readStateOf(store)).toEqual({
      agentLastReadAt: AGENT_LAST_READ_AT,
      adminRepliedAt: null,
    })
  })
})

// A WhatsApp call Meta counts as a contact touch opens the 24h window, so the
// inbox must unlock the reply box the moment its card lands — not only after
// a reload re-reads the column the finalize moved.
describe("chat store handleNewMessages messaging window", () => {
  const PREVIOUS_WINDOW = new Date("2026-09-17T08:00:00Z")
  const CALL_RANG_AT = "2026-09-18T09:55:00.000Z"

  const makeStore = (lastIncomingMessageAt: Date | null) => {
    const store = createChatStore()
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", new Date("2026-09-17T08:00:00Z")),
          contactRepliedAt: null,
          contactInboxes: [{ id: "ci-1", lastIncomingMessageAt }],
        },
      ] as never,
    })
    return store
  }

  const conversationOf = (store: ReturnType<typeof createChatStore>) =>
    store
      .getState()
      .conversations.find((c) => c.id === "conv-1") as unknown as {
      contactRepliedAt: Date | null
      contactLastReadAt?: Date | null
      contactInboxes: { lastIncomingMessageAt: Date | null }[]
    }

  const makeCallCard = (customerServiceWindowOpenedAt?: string) =>
    ({
      ...makeMessage("conv-1", new Date("2026-09-18T10:00:00Z")),
      id: "msg-call",
      messageType: "activity",
      senderType: "system",
      contentAttributes: {
        type: "whatsapp_call",
        direction: "userInitiated",
        status: "failed",
        ...(customerServiceWindowOpenedAt
          ? { customerServiceWindowOpenedAt }
          : {}),
      },
    }) as never

  beforeEach(() => {
    vi.clearAllMocks()
    setConversationUrl(null)
  })

  test("a call card carrying the stamp opens the window from the stamped moment", async () => {
    const store = makeStore(PREVIOUS_WINDOW)

    await store.getState().handleNewMessages([makeCallCard(CALL_RANG_AT)])

    expect(
      conversationOf(store).contactInboxes[0]?.lastIncomingMessageAt,
    ).toEqual(new Date(CALL_RANG_AT))
  })

  test("a call card is not the contact replying — last-seen timestamps stay put", async () => {
    const store = makeStore(PREVIOUS_WINDOW)

    await store.getState().handleNewMessages([makeCallCard(CALL_RANG_AT)])

    expect(conversationOf(store).contactRepliedAt).toBeNull()
  })

  test("a call card without the stamp leaves the window alone", async () => {
    const store = makeStore(PREVIOUS_WINDOW)

    await store.getState().handleNewMessages([makeCallCard()])

    expect(
      conversationOf(store).contactInboxes[0]?.lastIncomingMessageAt,
    ).toEqual(PREVIOUS_WINDOW)
  })

  test("an older stamp never shrinks a window a newer message already opened", async () => {
    const newer = new Date("2026-09-18T11:00:00Z")
    const store = makeStore(newer)

    await store.getState().handleNewMessages([makeCallCard(CALL_RANG_AT)])

    expect(
      conversationOf(store).contactInboxes[0]?.lastIncomingMessageAt,
    ).toEqual(newer)
  })

  test("a contact's message still opens the window and marks them as replied", async () => {
    const store = makeStore(PREVIOUS_WINDOW)
    const sentAt = new Date("2026-09-18T12:00:00Z")

    await store
      .getState()
      .handleNewMessages([makeMessage("conv-1", sentAt) as never])

    const conversation = conversationOf(store)
    expect(conversation.contactInboxes[0]?.lastIncomingMessageAt).toEqual(
      sentAt,
    )
    expect(conversation.contactRepliedAt).toEqual(sentAt)
    expect(conversation.contactLastReadAt).toEqual(sentAt)
  })
})

describe("chat store handleNewMessages response SLA snapshot", () => {
  const makeSlaStore = () => {
    const store = createChatStore()
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", new Date("2026-09-17T08:00:00Z")),
          responseDueAt: new Date("2026-09-17T09:00:00Z"),
          responseSlaBreachingAt: new Date("2026-09-17T08:45:00Z"),
          responseSlaTargetSeconds: 3600,
          contactInboxes: [{ id: "ci-1", lastIncomingMessageAt: null }],
        },
      ] as never,
    })
    return store
  }
  const slaOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations[0] as unknown as {
      responseDueAt: Date | null
      responseSlaBreachingAt: Date | null
      responseSlaTargetSeconds: number | null
    }
  const outgoing = (senderType: string, senderId: string | null) =>
    ({
      ...makeMessage("conv-1", new Date("2026-09-17T09:30:00Z")),
      id: `msg-${senderType}`,
      messageType: "outgoing",
      senderType,
      senderId,
    }) as never

  beforeEach(() => {
    vi.clearAllMocks()
    setConversationUrl(null)
  })

  test("an agent reply clears the snapshot so the pill and SLA filters update without a refetch", async () => {
    const store = makeSlaStore()

    await store.getState().handleNewMessages([outgoing("user", "agent-1")])

    expect(slaOf(store)).toMatchObject({
      responseDueAt: null,
      responseSlaBreachingAt: null,
      responseSlaTargetSeconds: null,
    })
  })

  test("a bot reply clears it only while the bot is enabled (mirrors the server close rule)", async () => {
    const enabled = makeSlaStore()
    enabled.setState({
      conversations: enabled
        .getState()
        .conversations.map((c) => ({ ...c, botEnabled: true })),
    })
    await enabled.getState().handleNewMessages([outgoing("bot", null)])
    expect(slaOf(enabled).responseDueAt).toBeNull()

    const paused = makeSlaStore()
    paused.setState({
      conversations: paused
        .getState()
        .conversations.map((c) => ({ ...c, botEnabled: false })),
    })
    await paused.getState().handleNewMessages([outgoing("bot", null)])
    expect(slaOf(paused).responseSlaTargetSeconds).toBe(3600)
  })

  test("a reply older than the latest customer message keeps the newer window's snapshot", async () => {
    const store = makeSlaStore()
    store.setState({
      conversations: store.getState().conversations.map((c) => ({
        ...c,
        contactRepliedAt: new Date("2026-09-17T09:45:00Z"),
      })),
    })

    // `outgoing` is stamped 09:30, before the 09:45 customer message.
    await store.getState().handleNewMessages([outgoing("user", "agent-1")])

    expect(slaOf(store).responseSlaTargetSeconds).toBe(3600)
  })

  test("a reply after the latest customer message clears it", async () => {
    const store = makeSlaStore()
    store.setState({
      conversations: store.getState().conversations.map((c) => ({
        ...c,
        contactRepliedAt: new Date("2026-09-17T09:15:00Z"),
      })),
    })

    await store.getState().handleNewMessages([outgoing("user", "agent-1")])

    expect(slaOf(store).responseDueAt).toBeNull()
  })

  test("a proactive WhatsApp template keeps the snapshot (the server keeps the window open)", async () => {
    const store = makeSlaStore()
    store.setState({
      conversations: store
        .getState()
        .conversations.map((c) => ({ ...c, botEnabled: true })),
    })
    await store.getState().handleNewMessages([
      {
        ...(outgoing("bot", null) as object),
        contentAttributes: { type: "whatsapp_template" },
      } as never,
    ])
    expect(slaOf(store).responseSlaTargetSeconds).toBe(3600)
  })

  test("a contact message leaves the snapshot alone", async () => {
    const store = makeSlaStore()

    await store
      .getState()
      .handleNewMessages([
        makeMessage("conv-1", new Date("2026-09-17T09:40:00Z")) as never,
      ])

    expect(slaOf(store).responseSlaTargetSeconds).toBe(3600)
  })
})

describe("chat store loadMoreMessages", () => {
  test("prepends the older page and advances the message cursor", async () => {
    const store = createChatStore()
    const existing = makeMessage("conv-1", new Date("2026-01-01T02:00:00Z"))
    store.setState({
      activeConversationId: "conv-1",
      messages: [existing] as never,
      nextCursorMessage: "cursor-1",
    })
    const older = makeMessage(
      "conv-1",
      new Date("2026-01-01T01:00:00Z"),
      "message-older",
    )
    const oldest = makeMessage(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
      "message-oldest",
    )
    // The API returns newest-first; the store reverses into display order.
    mockListMessagesAuthenticatedAPI.mockResolvedValue({
      data: [older, oldest],
      nextCursor: null,
    })

    await store.getState().loadMoreMessages("ws-1", 20)

    expect(mockListMessagesAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      perPage: 20,
      cursor: "cursor-1",
      conversationId: "conv-1",
    })
    expect(store.getState().messages).toEqual([oldest, older, existing])
    expect(store.getState().hasNextMessagePage).toBe(false)
    expect(store.getState().isLoadMoreMessage).toBe(false)
    expect(store.getState().lastPrependedCount).toBe(2)
    expect(store.getState().prependSeq).toBe(1)
    expect(store.getState().messagesConversationId).toBe("conv-1")
  })

  test("retains realtime messages that arrive while the older page loads", async () => {
    const store = createChatStore()
    const first = makeMessage(
      "conv-1",
      new Date("2026-01-01T01:00:00Z"),
      "message-1",
    )
    const second = makeMessage(
      "conv-1",
      new Date("2026-01-01T02:00:00Z"),
      "message-2",
    )
    const third = makeMessage(
      "conv-1",
      new Date("2026-01-01T03:00:00Z"),
      "message-3",
    )
    const fourth = makeMessage(
      "conv-1",
      new Date("2026-01-01T04:00:00Z"),
      "message-4",
    )
    const fifth = makeMessage(
      "conv-1",
      new Date("2026-01-01T05:00:00Z"),
      "message-5",
    )
    const oldest = makeMessage(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
      "message-0",
    )
    const { promise: page, resolve: resolvePage } = Promise.withResolvers<{
      data: TestMessage[]
      nextCursor: string | null
    }>()

    store.setState({
      activeConversationId: "conv-1",
      messages: [first, second, third] as never,
    })
    mockListMessagesAuthenticatedAPI.mockReturnValueOnce(page)

    const loadMore = store.getState().loadMoreMessages("ws-1", 20)
    store.getState().handleNewMessages([fourth] as never)
    store.getState().handleNewMessages([fifth] as never)
    resolvePage({ data: [oldest], nextCursor: null })

    await loadMore

    expect(store.getState().messages).toEqual([
      oldest,
      first,
      second,
      third,
      fourth,
      fifth,
    ])
  })

  test("deduplicates a page that overlaps messages already delivered by realtime", async () => {
    const store = createChatStore()
    const existing = makeMessage(
      "conv-1",
      new Date("2026-01-01T01:00:00Z"),
      "message-1",
    )
    const realtime = makeMessage(
      "conv-1",
      new Date("2026-01-01T02:00:00Z"),
      "message-2",
    )
    const oldest = makeMessage(
      "conv-1",
      new Date("2026-01-01T00:00:00Z"),
      "message-0",
    )

    store.setState({
      activeConversationId: "conv-1",
      messages: [existing] as never,
    })
    mockListMessagesAuthenticatedAPI.mockResolvedValueOnce({
      data: [realtime, existing, oldest],
      nextCursor: null,
    })

    const loadMore = store.getState().loadMoreMessages("ws-1", 20)
    store.getState().handleNewMessages([realtime] as never)
    await loadMore

    expect(store.getState().messages).toEqual([oldest, existing, realtime])
  })

  test("drops a page when the active conversation changes before it resolves", async () => {
    const store = createChatStore()
    const original = makeMessage(
      "conv-1",
      new Date("2026-01-01T01:00:00Z"),
      "message-1",
    )
    const current = makeMessage(
      "conv-2",
      new Date("2026-01-01T02:00:00Z"),
      "message-2",
    )
    const { promise: page, resolve: resolvePage } = Promise.withResolvers<{
      data: TestMessage[]
      nextCursor: string | null
    }>()

    store.setState({
      activeConversationId: "conv-1",
      messages: [original] as never,
    })
    mockListMessagesAuthenticatedAPI.mockReturnValueOnce(page)

    const loadMore = store.getState().loadMoreMessages("ws-1", 20)
    store.setState({
      activeConversationId: "conv-2",
      messages: [current] as never,
    })
    resolvePage({ data: [original], nextCursor: null })

    await loadMore

    expect(store.getState().messages).toEqual([current])
    expect(store.getState().isLoadMoreMessage).toBe(false)
  })

  test("keeps the latest load-more request active when an older conversation request settles", async () => {
    const store = createChatStore()
    const firstRequest = Promise.withResolvers<{
      data: TestMessage[]
      nextCursor: string | null
    }>()
    const secondRequest = Promise.withResolvers<{
      data: TestMessage[]
      nextCursor: string | null
    }>()
    const secondConversationMessage = makeMessage(
      "conv-2",
      new Date("2026-01-01T02:00:00Z"),
      "message-2",
    )

    store.setState({
      activeConversationId: "conv-1",
      nextCursorMessage: "cursor-1",
    })
    mockListMessagesAuthenticatedAPI
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise)

    const firstLoad = store.getState().loadMoreMessages("ws-1", 20)
    store.getState().setActiveConversationId("conv-2")
    const secondLoad = store.getState().loadMoreMessages("ws-1", 20)

    firstRequest.resolve({ data: [], nextCursor: "stale-cursor" })
    await firstLoad

    expect(store.getState().isLoadMoreMessage).toBe(true)
    expect(store.getState().nextCursorMessage).toBeNull()

    secondRequest.resolve({
      data: [secondConversationMessage],
      nextCursor: null,
    })
    await secondLoad

    expect(store.getState().isLoadMoreMessage).toBe(false)
    expect(store.getState().messages).toEqual([secondConversationMessage])
  })

  test("resets the in-flight flag when the request fails so a retry is possible", async () => {
    const store = createChatStore()
    store.setState({ activeConversationId: "conv-1" })
    mockListMessagesAuthenticatedAPI.mockRejectedValueOnce(
      new Error("network down"),
    )

    await expect(store.getState().loadMoreMessages("ws-1", 20)).rejects.toThrow(
      "network down",
    )
    expect(store.getState().isLoadMoreMessage).toBe(false)
    expect(store.getState().hasNextMessagePage).toBe(true)

    mockListMessagesAuthenticatedAPI.mockResolvedValueOnce({
      data: [],
      nextCursor: null,
    })
    await store.getState().loadMoreMessages("ws-1", 20)

    expect(mockListMessagesAuthenticatedAPI).toHaveBeenCalledTimes(2)
  })
})

describe("chat store inbox seed state", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("merges the server seed fields into the initial store state", () => {
    const seededMessage = makeMessage(
      "conv-seeded",
      new Date("2026-01-01T00:00:00Z"),
    )
    const seededContact = { id: "contact-seeded" }
    const store = createChatStore({
      conversations: [
        makeConversation("conv-seeded", new Date("2026-01-01T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [seededMessage] as never,
        nextCursorMessage: null,
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
      seededContact: seededContact as never,
    })

    expect(store.getState()).toMatchObject({
      activeConversationId: "conv-seeded",
      messages: [seededMessage],
      messagesConversationId: "conv-seeded",
      seededContact,
    })
  })

  test("loadInitialMessages skips the matching seeded page and fetches a different one", async () => {
    const store = createChatStore({
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [],
        nextCursorMessage: null,
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
    })

    await store.getState().loadInitialMessages("ws-1", 20)
    expect(mockListMessagesAuthenticatedAPI).not.toHaveBeenCalled()

    mockListMessagesAuthenticatedAPI.mockResolvedValue({
      data: [],
      nextCursor: null,
    })
    store.setState({ messagesConversationId: "conv-other" })

    await store.getState().loadInitialMessages("ws-1", 20)

    expect(mockListMessagesAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      perPage: 20,
      cursor: "",
      conversationId: "conv-seeded",
    })
  })

  test("clears the seed fields when changing conversations and resetting state", () => {
    const store = createChatStore({
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [],
        nextCursorMessage: null,
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
      seededContact: { id: "contact-seeded" } as never,
    })

    store.getState().setActiveConversationId("conv-other")

    expect(store.getState()).toMatchObject({
      messagesConversationId: null,
      seededContact: null,
    })

    store.setState({
      messagesConversationId: "conv-other",
      seededContact: { id: "contact-other" } as never,
    })
    store.getState().resetState()

    expect(store.getState()).toMatchObject({
      messagesConversationId: null,
      seededContact: null,
    })
  })

  test("re-selecting the open conversation keeps the thread intact", () => {
    const seededMessage = makeMessage(
      "conv-seeded",
      new Date("2026-01-01T00:00:00Z"),
    )
    const store = createChatStore({
      conversations: [
        makeConversation("conv-seeded", new Date("2026-01-01T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [seededMessage] as never,
        nextCursorMessage: "next-message",
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
      seededContact: { id: "contact-seeded" } as never,
    })

    store.getState().setActiveConversationId("conv-seeded")

    expect(store.getState()).toMatchObject({
      messages: [seededMessage],
      nextCursorMessage: "next-message",
      messagesConversationId: "conv-seeded",
      seededContact: { id: "contact-seeded" },
    })
  })

  test("resetState clears reply and post fields", () => {
    const store = createChatStore()
    store.setState({
      replyToMessage: makeMessage(
        "conv-seeded",
        new Date("2026-01-01T00:00:00Z"),
      ) as never,
      isPrivateReply: true,
      activePost: { id: "post-1" } as never,
    })

    store.getState().resetState()

    expect(store.getState()).toMatchObject({
      replyToMessage: null,
      isPrivateReply: false,
      activePost: null,
    })
  })

  // Deleting the open conversation must land on the empty state: moving on
  // to the next row would open (and read) a thread nobody chose.
  test("deleteConversation clears the selection and seed fields when it removes the active conversation", () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-seeded", new Date("2026-01-01T00:00:00Z")),
        makeConversation("conv-next", new Date("2026-01-02T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [
          makeMessage("conv-seeded", new Date("2026-01-01T00:00:00Z")),
        ] as never,
        nextCursorMessage: null,
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
      seededContact: { id: "contact-seeded" } as never,
    })

    store.getState().deleteConversation("conv-seeded")

    expect(store.getState()).toMatchObject({
      activeConversationId: null,
      messages: [],
      messagesConversationId: null,
      seededContact: null,
    })
  })

  test("deleteConversation publishes one consistent state when removing the active conversation", () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-active", new Date("2026-01-01T00:00:00Z")),
        makeConversation("conv-next", new Date("2026-01-02T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-active",
    })
    const notifications: {
      activeConversationId: string | null
      conversationIds: string[]
    }[] = []
    const unsubscribe = store.subscribe((state) => {
      notifications.push({
        activeConversationId: state.activeConversationId,
        conversationIds: state.conversations.map(
          (conversation) => conversation.id,
        ),
      })
    })

    store.getState().deleteConversation("conv-active")
    unsubscribe()

    expect(notifications).toEqual([
      {
        activeConversationId: null,
        conversationIds: ["conv-next"],
      },
    ])
  })

  test("deleteConversation leaves the seed fields untouched when it removes a background conversation", () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-seeded", new Date("2026-01-01T00:00:00Z")),
        makeConversation("conv-other", new Date("2026-01-02T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-seeded",
      messagesSeed: {
        messages: [],
        nextCursorMessage: null,
        hasNextMessagePage: true,
        messagesConversationId: "conv-seeded",
      },
      seededContact: { id: "contact-seeded" } as never,
    })

    store.getState().deleteConversation("conv-other")

    expect(store.getState()).toMatchObject({
      activeConversationId: "conv-seeded",
      messagesConversationId: "conv-seeded",
      seededContact: { id: "contact-seeded" },
    })
  })
})

describe("chat store manual unread marks", () => {
  const ids = (store: ReturnType<typeof createChatStore>) => [
    ...store.getState().manuallyUnreadConversationIds,
  ]

  test("markManuallyUnread records the id without touching other state", () => {
    const store = createChatStore({ activeConversationId: "conv-1" })

    store.getState().markManuallyUnread("conv-1")
    store.getState().markManuallyUnread("conv-1")

    expect(ids(store)).toEqual(["conv-1"])
    expect(store.getState().activeConversationId).toBe("conv-1")
  })

  test("markManuallyUnread publishes a new set so subscribers re-render", () => {
    const store = createChatStore()
    const before = store.getState().manuallyUnreadConversationIds

    store.getState().markManuallyUnread("conv-1")

    expect(store.getState().manuallyUnreadConversationIds).not.toBe(before)
    expect(before.size).toBe(0)
  })

  test("clearManuallyUnread removes the id and is a no-op for an unknown id", () => {
    const store = createChatStore()
    store.getState().markManuallyUnread("conv-1")
    const marked = store.getState().manuallyUnreadConversationIds

    store.getState().clearManuallyUnread("conv-other")
    expect(store.getState().manuallyUnreadConversationIds).toBe(marked)

    store.getState().clearManuallyUnread("conv-1")
    expect(ids(store)).toEqual([])
  })

  // Selecting the conversation again is the deliberate reopen that ends the
  // manual mark; selecting a different one leaves it in place.
  test("setActiveConversationId clears the mark only for the conversation being opened", () => {
    const store = createChatStore()
    store.getState().markManuallyUnread("conv-1")
    store.getState().markManuallyUnread("conv-2")

    store.getState().setActiveConversationId("conv-1")

    expect(ids(store)).toEqual(["conv-2"])

    store.getState().setActiveConversationId(null)

    expect(ids(store)).toEqual(["conv-2"])
  })

  test("deleteConversation drops the mark of the removed conversation", () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-1", new Date("2026-01-01T00:00:00Z")),
        makeConversation("conv-2", new Date("2026-01-02T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-2",
    })
    store.getState().markManuallyUnread("conv-1")
    store.getState().markManuallyUnread("conv-2")

    store.getState().deleteConversation("conv-1")
    expect(ids(store)).toEqual(["conv-2"])

    store.getState().deleteConversation("conv-2")
    expect(ids(store)).toEqual([])
  })

  test("resetState forgets the marks along with the list", () => {
    const store = createChatStore()
    store.getState().markManuallyUnread("conv-1")

    store.getState().resetState()

    expect(ids(store)).toEqual([])
  })

  // The call panel navigates with openConversation; landing on the thread
  // that is already open is still a deliberate open.
  test("openConversation on the already-active conversation clears its mark", async () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-1", new Date("2026-01-01T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-1",
    })
    store.getState().markManuallyUnread("conv-1")

    await expect(
      store.getState().openConversation("ws-1", "conv-1"),
    ).resolves.toBe(true)

    expect(ids(store)).toEqual([])
    expect(store.getState().openRequestNonce).toBe(1)
    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("applyUnreadResult mirrors the server cursor while the mark stands", () => {
    const store = createChatStore({
      conversations: [
        makeConversation("conv-1", new Date("2026-01-02T00:00:00Z")),
      ] as never,
    })
    store.getState().markManuallyUnread("conv-1")

    store.getState().applyUnreadResult("conv-1", null)

    expect(store.getState().conversations[0]?.agentLastReadAt).toBeNull()
  })

  // A reopen while the unread write was in flight is the newer intent: the
  // stale unread cursor arriving afterwards must not undo it.
  test("applyUnreadResult drops the result once the conversation was reopened", () => {
    const readAt = new Date("2026-01-03T00:00:00Z")
    const store = createChatStore({
      conversations: [
        {
          ...makeConversation("conv-1", new Date("2026-01-02T00:00:00Z")),
          agentLastReadAt: readAt,
        },
      ] as never,
    })
    store.getState().markManuallyUnread("conv-1")
    store.getState().setActiveConversationId("conv-1")

    store.getState().applyUnreadResult("conv-1", null)

    expect(store.getState().conversations[0]?.agentLastReadAt).toBe(readAt)
  })
})

describe("createChatStore seed invariant check", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("warns when activeConversationId is not present in the seeded conversations list", () => {
    createChatStore({
      conversations: [
        makeConversation("conv-listed", new Date("2026-01-01T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-missing",
    })

    expect(loggerWarnMock).toHaveBeenCalledWith(
      { activeConversationId: "conv-missing" },
      "createChatStore: activeConversationId in the seeded initial state is not present in the seeded conversations list",
    )
  })

  test("does not warn when activeConversationId is present in the seeded conversations list", () => {
    createChatStore({
      conversations: [
        makeConversation("conv-listed", new Date("2026-01-01T00:00:00Z")),
      ] as never,
      activeConversationId: "conv-listed",
    })

    expect(loggerWarnMock).not.toHaveBeenCalled()
  })

  test("does not warn when no seed is provided", () => {
    createChatStore()

    expect(loggerWarnMock).not.toHaveBeenCalled()
  })
})

describe("chat store send queues", () => {
  const queued = (clientId: string) => ({
    clientId,
    input: { text: clientId } as never,
  })

  test("a queue is created on first use and survives switching the active conversation", async () => {
    const store = createChatStore()
    const { enqueueSend } = await import(
      "../src/features/messages/lib/send-queue"
    )

    store
      .getState()
      .updateSendQueue("conv-1", (queue) => enqueueSend(queue, queued("a")))
    store.setState({ activeConversationId: "conv-2" })

    expect(store.getState().sendQueues["conv-1"]?.waiting).toHaveLength(1)
  })

  test("queues of different conversations are independent", async () => {
    const store = createChatStore()
    const { enqueueSend } = await import(
      "../src/features/messages/lib/send-queue"
    )

    store
      .getState()
      .updateSendQueue("conv-1", (queue) => enqueueSend(queue, queued("a")))
    store
      .getState()
      .updateSendQueue("conv-2", (queue) => enqueueSend(queue, queued("b")))

    expect(store.getState().sendQueues["conv-1"]?.waiting[0]?.clientId).toBe(
      "a",
    )
    expect(store.getState().sendQueues["conv-2"]?.waiting[0]?.clientId).toBe(
      "b",
    )
  })

  test("a result settles the matching in-flight message in whichever queue holds it", async () => {
    const store = createChatStore()
    const { enqueueSend, markSendSubmitted } = await import(
      "../src/features/messages/lib/send-queue"
    )
    store
      .getState()
      .updateSendQueue("conv-1", (queue) =>
        markSendSubmitted(enqueueSend(queue, queued("a")), "a", 0),
      )

    store
      .getState()
      .settleSendResult({ clientId: "a", messageId: "m-a", error: null })

    expect(store.getState().sendQueues["conv-1"]?.inFlight).toBeNull()
  })

  test("a drained queue is dropped once its gap is over, so the map keeps only live conversations", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const store = createChatStore()
      const { enqueueSend, markSendSubmitted } = await import(
        "../src/features/messages/lib/send-queue"
      )
      store
        .getState()
        .updateSendQueue("conv-1", (queue) =>
          markSendSubmitted(enqueueSend(queue, queued("a")), "a", 0),
        )
      store.getState().settleSendResult({ clientId: "a", error: null })
      // Still inside the 500 ms gap: kept so the next message waits for it.
      expect(store.getState().sendQueues["conv-1"]).toBeDefined()

      vi.advanceTimersByTime(1000)
      store.getState().updateSendQueue("conv-2", (queue) => queue)

      expect(store.getState().sendQueues["conv-1"]).toBeUndefined()
      expect(store.getState().sendQueues["conv-2"]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  test("a failure result holds the queue only when messages wait behind it", async () => {
    const store = createChatStore()
    const { enqueueSend, markSendSubmitted } = await import(
      "../src/features/messages/lib/send-queue"
    )
    store
      .getState()
      .updateSendQueue("conv-1", (queue) =>
        markSendSubmitted(
          enqueueSend(enqueueSend(queue, queued("a")), queued("b")),
          "a",
          0,
        ),
      )

    store.getState().settleSendResult({ clientId: "a", error: "refused" })

    expect(store.getState().sendQueues["conv-1"]?.holdReason).toBe("failed")
  })

  test("a result nobody is waiting for keeps the state reference", () => {
    const store = createChatStore()
    const before = store.getState()

    store.getState().settleSendResult({ clientId: "stray", error: null })

    expect(store.getState()).toBe(before)
  })
})

describe("applyConversationParticipantReply", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 10, minute))
  const reply = (userId: string, minute: number) => ({
    userId,
    name: `Name ${userId}`,
    image: null,
    lastRepliedAt: at(minute),
  })
  const withParticipants = (participants: ReturnType<typeof reply>[]) => {
    const store = createChatStore()
    store.setState({
      conversations: [
        {
          ...makeConversation("conv-1", at(0)),
          recentParticipants: participants,
        },
        { ...makeConversation("conv-2", at(0)), recentParticipants: [] },
      ] as never,
    })
    return store
  }
  const idsOf = (store: ReturnType<typeof createChatStore>, index = 0) =>
    store
      .getState()
      .conversations[index]?.recentParticipants.map((p) => p.userId)

  test("puts a new member first and keeps the preview at three", () => {
    const store = withParticipants([
      reply("1", 30),
      reply("2", 20),
      reply("3", 10),
    ])

    store.getState().applyConversationParticipantReply("conv-1", reply("4", 40))

    expect(idsOf(store)).toEqual(["4", "1", "2"])
  })

  test("a newer reply moves an existing member up without duplicating them", () => {
    const store = withParticipants([reply("1", 30), reply("2", 20)])

    store.getState().applyConversationParticipantReply("conv-1", reply("2", 50))

    expect(idsOf(store)).toEqual(["2", "1"])
  })

  test("a duplicate or older reply leaves the store untouched", () => {
    const store = withParticipants([reply("1", 30), reply("2", 20)])
    const before = store.getState()

    store.getState().applyConversationParticipantReply("conv-1", reply("1", 30))
    store.getState().applyConversationParticipantReply("conv-1", reply("2", 1))

    expect(store.getState()).toBe(before)
  })

  test("an unloaded conversation is ignored and others are not touched", () => {
    const store = withParticipants([reply("1", 30)])
    const before = store.getState()

    store
      .getState()
      .applyConversationParticipantReply("missing", reply("9", 60))

    expect(store.getState()).toBe(before)
    expect(idsOf(store, 1)).toEqual([])
  })

  test("replaceConversationRecentParticipants takes the server's list, capped at three", () => {
    const store = withParticipants([reply("1", 30)])

    store
      .getState()
      .replaceConversationRecentParticipants("conv-1", [
        reply("5", 50),
        reply("6", 40),
        reply("7", 30),
        reply("8", 20),
      ])

    expect(idsOf(store)).toEqual(["5", "6", "7"])
  })

  test("replaceConversationRecentParticipants can empty a row", () => {
    const store = withParticipants([reply("1", 30)])

    store.getState().replaceConversationRecentParticipants("conv-1", [])

    expect(idsOf(store)).toEqual([])
  })

  test("only the targeted conversation changes", () => {
    const store = withParticipants([reply("1", 30)])

    store.getState().applyConversationParticipantReply("conv-2", reply("5", 60))

    expect(idsOf(store, 0)).toEqual(["1"])
    expect(idsOf(store, 1)).toEqual(["5"])
  })
})

describe("applyMembership (filtered list kept in step with events)", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const member = (id: string, seconds: number | null) => ({
    id,
    lastActivityAt: seconds === null ? null : at(seconds),
    contactRepliedAt: null,
  })
  const seeded = () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      conversations: [
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
        makeConversation("10", at(10)),
      ] as never,
    })
    return store
  }
  const ids = (store: ReturnType<typeof seeded>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  test("a checked row that is no longer a member leaves the list", () => {
    const store = seeded()
    store.getState().applyMembership(["20", "10"], [member("10", 10)])
    expect(ids(store)).toEqual(["30", "10"])
  })

  test("removing every loaded row keeps the next cursor, so the next page stays reachable", () => {
    const store = seeded()
    store.setState({ nextCursorConversation: "cursor-1" })

    store.getState().applyMembership(["30", "20", "10"], [])

    expect(ids(store)).toEqual([])
    expect(selectListedConversationCount(store.getState())).toBe(0)
    expect(store.getState().nextCursorConversation).toBe("cursor-1")
    expect(selectHasNextConversationPage(store.getState())).toBe(true)
  })

  test("rows that were not asked about are never removed", () => {
    const store = seeded()
    store.getState().applyMembership(["20"], [])
    expect(ids(store)).toEqual(["30", "10"])
  })

  test("the open conversation stays when it stops matching, until another is opened", () => {
    const store = seeded()
    store.setState({ activeConversationId: "20" })
    store.getState().applyMembership(["20"], [])
    expect(ids(store)).toEqual(["30", "20", "10"])
    expect(store.getState().retainedConversationId).toBe("20")
    expect(selectListedConversationCount(store.getState())).toBe(2)

    store.getState().setActiveConversationId("30")

    expect(ids(store)).toEqual(["30", "10"])
  })

  const visibleIds = (store: ReturnType<typeof seeded>) =>
    selectVisibleConversations(
      store.getState().conversations,
      store.getState(),
    ).map((conversation) => conversation.id)

  describe("the open conversation a filter change carries into the new list", () => {
    test("is carried, kept for the thread and not a rendered row", () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })

      store.getState().setFilters({ tagIds: ["7"] })

      expect(store.getState().retainedConversationId).toBe("20")
      expect(store.getState().isRetainedConversationCarried).toBe(true)
      expect(ids(store)).toEqual(["20"])
      expect(visibleIds(store)).toEqual([])
      expect(selectListedConversationCount(store.getState())).toBe(0)
    })

    test("takes its sorted place as a normal row once a page lists it", async () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters({ tagIds: ["7"] })
      mockConversationPage([
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
        makeConversation("10", at(10)),
      ] as TestConversation[])

      await store.getState().loadMoreConversations("ws-1")

      expect(store.getState().retainedConversationId).toBeNull()
      expect(store.getState().isRetainedConversationCarried).toBe(false)
      expect(visibleIds(store)).toEqual(["30", "20", "10"])
    })

    test("takes its place when a membership answer lists it", () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters({ tagIds: ["7"] })

      store.getState().applyMembership(["20"], [member("20", 20)])

      expect(store.getState().isRetainedConversationCarried).toBe(false)
      expect(visibleIds(store)).toEqual(["20"])
    })

    test("stays carried when a membership answer does not list it", () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters({ tagIds: ["7"] })

      store.getState().applyMembership(["20"], [])

      expect(store.getState().isRetainedConversationCarried).toBe(true)
      expect(visibleIds(store)).toEqual([])
    })
  })

  describe("a filter change that no longer narrows the list", () => {
    test.each([
      ["no filter at all", {}],
      ["a sort order only", { order: "waitingLongest" }],
    ])("shows the open conversation on top again (%s)", (_name, filters) => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters({ tagIds: ["7"] })
      expect(visibleIds(store)).toEqual([])

      store.getState().setFilters(filters as never)

      expect(store.getState().retainedConversationId).toBeNull()
      expect(store.getState().isRetainedConversationCarried).toBe(false)
      expect(visibleIds(store)).toEqual(["20"])
      expect(selectListedConversationCount(store.getState())).toBe(1)
    })

    test("a narrowing filter hides it", () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })

      store.getState().setFilters({ tagIds: ["7"] })

      expect(visibleIds(store)).toEqual([])
    })
  })

  test("a first page that lists the row kept on an unfiltered list leaves exactly one copy, on top", async () => {
    const store = seeded()
    store.setState({ activeConversationId: "20" })
    store.getState().setFilters({})
    mockConversationPage([
      makeConversation("30", at(30)),
      makeConversation("20", at(20)),
      makeConversation("10", at(10)),
    ] as TestConversation[])

    await store.getState().loadMoreConversations("ws-1")

    expect(ids(store)).toEqual(["20", "30", "10"])
  })

  describe("a head refresh or the tail re-read that lists the carried row", () => {
    const carried = () => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters({ tagIds: ["7"] })
      return store
    }

    test("a page returned by scrolling releases it into its sorted place", async () => {
      const store = carried()
      store.setState({ nextCursorConversation: "c1" })
      mockConversationPage([
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
      ] as TestConversation[])

      await store.getState().loadMoreConversations("ws-1")

      expect(store.getState().isRetainedConversationCarried).toBe(false)
      expect(visibleIds(store)).toEqual(["30", "20"])
    })

    test("a head refresh releases it into its sorted place", async () => {
      vi.useFakeTimers()
      try {
        const store = carried()
        mockConversationPage([
          makeConversation("30", at(30)),
          makeConversation("20", at(20)),
        ] as TestConversation[])

        store.getState().scheduleConversationHeadRefresh("ws-1")
        await vi.advanceTimersByTimeAsync(10_000)

        expect(store.getState().retainedConversationId).toBeNull()
        expect(store.getState().isRetainedConversationCarried).toBe(false)
        expect(visibleIds(store)).toEqual(["30", "20"])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe("mark as unread on the open conversation", () => {
    test.each([
      ["a message-reactive filter", { tags: ["unread"] }],
      ["a filter that never re-checks", { kind: "comment" }],
    ])("never hands a carried row back to the list (%s)", (_name, filters) => {
      const store = seeded()
      store.setState({ activeConversationId: "20" })
      store.getState().setFilters(filters as never)

      store.getState().markManuallyUnread("20")

      expect(store.getState().retainedConversationId).toBe("20")
      expect(store.getState().isRetainedConversationCarried).toBe(true)
      expect(visibleIds(store)).toEqual([])
      expect(selectListedConversationCount(store.getState())).toBe(0)

      store.getState().setActiveConversationId(null)

      expect(ids(store)).toEqual([])
    })
  })

  test("deleting the open carried conversation clears the retained id and flag", () => {
    const store = seeded()
    store.setState({ activeConversationId: "20" })
    store.getState().setFilters({ tagIds: ["7"] })

    store.getState().deleteConversation("20")

    expect(store.getState().retainedConversationId).toBeNull()
    expect(store.getState().isRetainedConversationCarried).toBe(false)
    expect(store.getState().activeConversationId).toBeNull()
  })

  test("a listed row that stops matching once opened is not carried: it stays in place", () => {
    const store = seeded()
    store.setState({ activeConversationId: "20" })

    store.getState().applyMembership(["20"], [])

    expect(store.getState().isRetainedConversationCarried).toBe(false)
    expect(visibleIds(store)).toEqual(["30", "20", "10"])
  })

  test("opening another conversation clears the carried flag with the row", () => {
    const store = seeded()
    store.setState({
      activeConversationId: "20",
      retainedConversationId: "20",
      isRetainedConversationCarried: true,
    })

    store.getState().setActiveConversationId("30")

    expect(store.getState().isRetainedConversationCarried).toBe(false)
    expect(ids(store)).toEqual(["30", "10"])
  })

  describe("a head or page response that started before a removal", () => {
    type Page = {
      data: ReturnType<typeof makeConversation>[]
      nextCursor: null
    }
    const tagged = () => {
      const store = seeded()
      store.setState({ filters: { tagIds: ["7"] } })
      return store
    }

    test("a head refresh orders a newly matching row by activity, not in front", async () => {
      const store = createChatStore()
      store.setState({
        isFirstLoadConversation: false,
        filters: { tagIds: ["7"] },
        conversations: [
          makeConversation("30", at(30)),
          makeConversation("10", at(10)),
        ] as never,
      })
      mockConversationPage([
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
        makeConversation("10", at(10)),
      ])

      store.getState().scheduleConversationHeadRefresh("ws-1")

      await vi.waitFor(() => expect(ids(store)).toEqual(["30", "20", "10"]))
    })

    test("a head refresh leaves the order of the loaded rows alone and only places the new row", async () => {
      const store = createChatStore()
      // Unfiltered: the open conversation (older than the page) is shown on top.
      store.setState({
        isFirstLoadConversation: false,
        activeConversationId: "5",
        conversations: [
          makeConversation("5", at(5)),
          makeConversation("30", at(30)),
          makeConversation("10", at(10)),
        ] as never,
      })
      mockConversationPage([
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
        makeConversation("10", at(10)),
      ])

      store.getState().scheduleConversationHeadRefresh("ws-1")

      await vi.waitFor(() =>
        expect(ids(store)).toEqual(["5", "30", "20", "10"]),
      )
    })

    test("a head refresh keeps a row that was surfaced on top where it is", async () => {
      const store = createChatStore()
      store.setState({
        isFirstLoadConversation: false,
        conversations: [
          makeConversation("10", at(10)),
          makeConversation("30", at(30)),
        ] as never,
      })
      mockConversationPage([
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
      ])

      store.getState().scheduleConversationHeadRefresh("ws-1")

      await vi.waitFor(() => expect(ids(store)).toEqual(["10", "30", "20"]))
    })

    test("cannot put back a row the membership re-check removed", async () => {
      const store = tagged()
      const head = Promise.withResolvers<Page>()
      mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
        () => head.promise,
      )
      store.getState().scheduleConversationHeadRefresh("ws-1")

      store.getState().applyMembership(["20"], [])
      head.resolve({
        data: [
          makeConversation("30", at(30)),
          makeConversation("20", at(20)),
          makeConversation("10", at(10)),
        ],
        nextCursor: null,
      })
      await head.promise
      await Promise.resolve()

      expect(ids(store)).toEqual(["30", "10"])
    })

    describe("when the row the answer excludes is the open one", () => {
      const openAndHeadPending = () => {
        const store = tagged()
        store.setState({ activeConversationId: "20" })
        const head = Promise.withResolvers<Page>()
        mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
          () => head.promise,
        )
        store.getState().scheduleConversationHeadRefresh("ws-1")
        store.getState().applyMembership(["20"], [])
        return { store, head }
      }
      const staleHead = (): Page => ({
        data: [
          makeConversation("30", at(30)),
          makeConversation("20", at(20)),
          makeConversation("10", at(10)),
        ],
        nextCursor: null,
      })

      test("an older response does not turn the kept row back into a result", async () => {
        const { store, head } = openAndHeadPending()

        head.resolve(staleHead())
        await head.promise
        await Promise.resolve()

        expect(store.getState().retainedConversationId).toBe("20")
        expect(selectListedConversationCount(store.getState())).toBe(2)
      })

      test("an older response cannot bring the row back after another one was opened", async () => {
        const { store, head } = openAndHeadPending()
        store.getState().setActiveConversationId("30")
        expect(ids(store)).toEqual(["30", "10"])

        head.resolve(staleHead())
        await head.promise
        await Promise.resolve()

        expect(ids(store)).toEqual(["30", "10"])
      })
    })

    test("a page response cannot append a removed row either, and a later request can list it again", async () => {
      const store = tagged()
      store.setState({ nextCursorConversation: "cursor-1" })
      const page = Promise.withResolvers<Page>()
      mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
        () => page.promise,
      )
      const load = store.getState().loadMoreConversations("ws-1")

      store.getState().applyMembership(["20"], [])
      page.resolve({
        data: [makeConversation("20", at(20)), makeConversation("5", at(5))],
        nextCursor: null,
      })
      await load

      expect(ids(store)).toEqual(["30", "10", "5"])

      mockConversationPage([makeConversation("20", at(20))])
      store.getState().scheduleConversationHeadRefresh("ws-1")

      await vi.waitFor(() =>
        expect(ids(store)).toEqual(["30", "20", "10", "5"]),
      )
    })
  })

  test("a kept conversation the answer lists again is a match and stays after another is opened", () => {
    const store = seeded()
    store.setState({
      activeConversationId: "20",
      retainedConversationId: "20",
    })

    store.getState().applyMembership(["20"], [member("20", 20)])
    store.getState().setActiveConversationId("30")

    expect(store.getState().retainedConversationId).toBeNull()
    expect(ids(store)).toEqual(["30", "20", "10"])
    expect(selectListedConversationCount(store.getState())).toBe(3)
  })

  test("marking the kept conversation unread hands its row back to the list, which re-checks it", () => {
    const store = seeded()
    store.setState({
      activeConversationId: "20",
      retainedConversationId: "20",
      filters: { tags: ["unread"] },
    })

    store.getState().markManuallyUnread("20")
    store.getState().setActiveConversationId(null)

    expect(store.getState().retainedConversationId).toBeNull()
    expect(ids(store)).toEqual(["30", "20", "10"])

    store.getState().applyMembership(["20"], [])

    expect(ids(store)).toEqual(["30", "10"])
  })

  test("marking the kept conversation unread keeps it flagged under filters that never re-check, so closing drops it", () => {
    const store = seeded()
    store.setState({
      activeConversationId: "20",
      retainedConversationId: "20",
      filters: { kind: "comment" },
    })

    store.getState().markManuallyUnread("20")
    store.getState().setActiveConversationId(null)

    expect(ids(store)).toEqual(["30", "10"])
  })

  test("a kept row that a member answer lists again is re-sorted, not left pinned", () => {
    const store = seeded()
    store.setState({
      activeConversationId: "30",
      retainedConversationId: "10",
      conversations: [
        makeConversation("10", at(10)),
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
      ] as never,
    })

    store.getState().applyMembership(["10"], [member("10", 10)])

    expect(ids(store)).toEqual(["30", "20", "10"])
  })

  test("a row whose sort key moved is re-sorted by the list's order", () => {
    const store = seeded()
    store.getState().applyMembership(["10"], [member("10", 40)])
    expect(ids(store)).toEqual(["10", "30", "20"])
  })

  test("waiting-longest order sorts the oldest unanswered message first", () => {
    const store = seeded()
    store.setState({ filters: { order: "waitingLongest" } })
    store.getState().applyMembership(
      ["30", "20", "10"],
      [
        { ...member("30", 30), contactRepliedAt: at(5) },
        { ...member("20", 20), contactRepliedAt: at(1) },
        { ...member("10", 10), contactRepliedAt: at(9) },
      ],
    )
    expect(ids(store)).toEqual(["20", "30", "10"])
  })

  test("an answer that changes nothing leaves the state untouched", () => {
    const store = seeded()
    const before = store.getState().conversations
    store
      .getState()
      .applyMembership(
        ["30", "20", "10"],
        [member("30", 30), member("20", 20), member("10", 10)],
      )
    expect(store.getState().conversations).toBe(before)
  })
})

describe("chat store lists in another order than recent activity", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const waiting = (id: string, repliedSeconds: number) =>
    ({
      ...makeConversation(id, at(repliedSeconds)),
      contactRepliedAt: at(repliedSeconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)
  const waitingLongestStore = (rows: ReturnType<typeof waiting>[]) => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      conversations: rows as never,
      filters: { replyState: "unreplied", order: "waitingLongest" },
    })
    return store
  }

  test("a customer who writes again goes where waiting longest sorts them, not on top", () => {
    const store = waitingLongestStore([
      waiting("10", 10),
      waiting("20", 20),
      waiting("30", 30),
    ])

    store.getState().handleNewMessages([makeMessage("10", at(40)) as never])

    expect(idsOf(store)).toEqual(["20", "30", "10"])
  })

  test("the same message still puts the row on top under recent activity", () => {
    const store = createChatStore()
    store.setState({
      conversations: [waiting("10", 10), waiting("20", 20)] as never,
    })

    store.getState().handleNewMessages([makeMessage("20", at(40)) as never])

    expect(idsOf(store)).toEqual(["20", "10"])
  })

  test("a head refresh merges new rows by the order, not in front", async () => {
    const store = waitingLongestStore([waiting("10", 10), waiting("30", 30)])
    mockConversationPage([waiting("20", 20)])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() => expect(idsOf(store)).toEqual(["10", "20", "30"]))
  })

  test("a membership answer never moves a key backwards", () => {
    const store = waitingLongestStore([waiting("10", 10), waiting("20", 20)])

    store
      .getState()
      .applyMembership(
        ["20"],
        [{ id: "20", lastActivityAt: at(5), contactRepliedAt: at(5) }],
      )

    expect(idsOf(store)).toEqual(["10", "20"])
    expect(store.getState().conversations[1]).toMatchObject({
      contactRepliedAt: at(20),
    })
  })
})

describe("chat store list scrolled to its end under a membership filter", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const row = (id: string, repliedSeconds: number) =>
    ({
      ...makeConversation(id, at(repliedSeconds)),
      contactRepliedAt: at(repliedSeconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  /** A two-page list loaded to its end: the first page is read by the seed, the second by scrolling. */
  const loadedToTheEnd = async (
    filters: Record<string, unknown>,
    pages: { first: ReturnType<typeof row>[]; last: ReturnType<typeof row>[] },
  ) => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: filters as never,
      conversations: pages.first as never,
      nextCursorConversation: "cursor-1",
    })
    mockConversationPage(pages.last as never)
    await store.getState().loadMoreConversations("ws-1")
    expect(store.getState().nextCursorConversation).toBeNull()
    return store
  }
  /** The server answers the first page (no cursor) and the last page (the cursor the scroll used) separately. */
  const serverReturns = (
    first: ReturnType<typeof row>[],
    last: ReturnType<typeof row>[],
    lastNextCursor: string | null = null,
  ) => {
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      ({ cursor }: { cursor: string }) =>
        Promise.resolve(
          cursor === ""
            ? { data: first, nextCursor: "cursor-1" }
            : { data: last, nextCursor: lastNextCursor },
        ),
    )
  }

  test("a customer who starts waiting sorts last and still appears (waiting longest)", async () => {
    const store = await loadedToTheEnd(
      { replyState: "unreplied", order: "waitingLongest" },
      { first: [row("1", 1), row("2", 2)], last: [row("3", 3)] },
    )
    serverReturns([row("1", 1), row("2", 2)], [row("3", 3), row("9", 9)])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() => expect(idsOf(store)).toEqual(["1", "2", "3", "9"]))
    expect(store.getState().nextCursorConversation).toBeNull()
  })

  test("an older conversation that starts to match appears at the end (recent activity)", async () => {
    const store = await loadedToTheEnd(
      { tagIds: ["7"] },
      { first: [row("30", 30), row("20", 20)], last: [row("10", 10)] },
    )
    serverReturns([row("30", 30), row("20", 20)], [row("10", 10), row("5", 5)])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() =>
      expect(idsOf(store)).toEqual(["30", "20", "10", "5"]),
    )
  })

  test("a tail that spills onto another page makes the list scrollable again", async () => {
    const store = await loadedToTheEnd(
      { tagIds: ["7"] },
      { first: [row("30", 30)], last: [row("10", 10)] },
    )
    serverReturns([row("30", 30)], [row("10", 10), row("5", 5)], "cursor-2")

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() =>
      expect(store.getState().nextCursorConversation).toBe("cursor-2"),
    )
    expect(idsOf(store)).toEqual(["30", "10", "5"])
  })

  test("the tail re-read releases a carried row it lists and places it by order", async () => {
    const store = await loadedToTheEnd(
      { tagIds: ["7"] },
      { first: [row("30", 30)], last: [row("10", 10)] },
    )
    // The open conversation was carried in by a filter change.
    store.setState({
      activeConversationId: "5",
      retainedConversationId: "5",
      isRetainedConversationCarried: true,
      conversations: [row("5", 5), ...store.getState().conversations] as never,
    })
    serverReturns([row("30", 30)], [row("10", 10), row("5", 5)])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() =>
      expect(store.getState().retainedConversationId).toBeNull(),
    )
    expect(store.getState().isRetainedConversationCarried).toBe(false)
    expect(idsOf(store)).toEqual(["30", "10", "5"])
  })

  test("a list without a membership filter never asks for the tail", async () => {
    const store = await loadedToTheEnd(
      {},
      { first: [row("30", 30)], last: [row("10", 10)] },
    )
    mockListConversationsByPOSTAuthenticatedAPI.mockClear()
    serverReturns([row("30", 30)], [row("10", 10)])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        1,
      ),
    )
    await Promise.resolve()
    expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(1)
  })

  test("a filter change cancels a tail request that is still on its way", async () => {
    const store = await loadedToTheEnd(
      { tagIds: ["7"] },
      { first: [row("30", 30)], last: [row("10", 10)] },
    )
    const tail = Promise.withResolvers<{
      data: ReturnType<typeof row>[]
      nextCursor: null
    }>()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      ({ cursor }: { cursor: string }) =>
        cursor === ""
          ? Promise.resolve({ data: [row("30", 30)], nextCursor: "cursor-1" })
          : tail.promise,
    )
    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        3,
      ),
    )

    store.getState().setFilters({ tagIds: ["8"] })
    tail.resolve({ data: [row("5", 5)], nextCursor: null })
    await tail.promise
    await Promise.resolve()

    expect(idsOf(store)).toEqual([])
  })
})

describe("chat store filter change with a conversation open", () => {
  const stamp = new Date("2026-01-01T00:00:00Z")
  const openStore = () => {
    const store = createChatStore()
    const thread = [makeMessage("open", stamp)]
    store.setState({
      isFirstLoadConversation: false,
      conversations: [
        makeConversation("other", stamp),
        makeConversation("open", stamp),
      ] as never,
      nextCursorConversation: "cursor-1",
      activeConversationId: "open",
      messages: thread as never,
      messagesConversationId: "open",
      seededContact: { id: "contact-open" } as never,
    })
    return { store, thread }
  }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  test("keeps the open conversation, its row and its thread, and resets the rest", () => {
    const { store, thread } = openStore()

    store.getState().setFilters({ tags: ["unread"] })

    expect(idsOf(store)).toEqual(["open"])
    expect(store.getState()).toMatchObject({
      activeConversationId: "open",
      messages: thread,
      messagesConversationId: "open",
      seededContact: { id: "contact-open" },
      nextCursorConversation: null,
      isFirstLoadConversation: true,
      filters: { tags: ["unread"] },
    })
  })

  test("the open conversation is not duplicated when the new first page contains it", async () => {
    const { store } = openStore()
    store.getState().setFilters({ tags: ["unread"] })
    mockConversationPage([
      makeConversation("fresh", stamp),
      makeConversation("open", stamp),
    ])

    await store.getState().loadMoreConversations("ws-1")

    // The server's copy takes its sorted position; the pinned copy is gone.
    expect(idsOf(store)).toEqual(["fresh", "open"])
    expect(store.getState().retainedConversationId).toBeNull()
  })

  test("a head refresh that contains the open conversation also unpins it", async () => {
    const { store } = openStore()
    store.getState().setFilters({ tags: ["unread"] })
    mockConversationPage([
      makeConversation("fresh", stamp),
      makeConversation("open", stamp),
    ])

    store.getState().scheduleConversationHeadRefresh("ws-1")

    await vi.waitFor(() => expect(idsOf(store)).toEqual(["fresh", "open"]))
    expect(store.getState().retainedConversationId).toBeNull()
  })

  test("the kept row is not counted as a listed row", async () => {
    const { store } = openStore()
    store.getState().setFilters({ tags: ["unread"] })

    expect(selectListedConversationCount(store.getState())).toBe(0)

    mockConversationPage([makeConversation("fresh", stamp)])
    await store.getState().loadMoreConversations("ws-1")

    expect(selectListedConversationCount(store.getState())).toBe(1)
  })

  test("a kept row that does not match goes once another conversation is opened", async () => {
    const { store } = openStore()
    store.getState().setFilters({ tags: ["unread"] })
    mockConversationPage([makeConversation("fresh", stamp)])
    await store.getState().loadMoreConversations("ws-1")
    expect(idsOf(store)).toEqual(["open", "fresh"])

    store.getState().setActiveConversationId("fresh")

    expect(idsOf(store)).toEqual(["fresh"])
  })

  test("a kept row that the new list contains stays after another conversation is opened", async () => {
    const { store } = openStore()
    store.getState().setFilters({ tags: ["unread"] })
    mockConversationPage([
      makeConversation("fresh", stamp),
      makeConversation("open", stamp),
    ])
    await store.getState().loadMoreConversations("ws-1")

    store.getState().setActiveConversationId("fresh")

    expect(idsOf(store)).toEqual(["fresh", "open"])
  })

  test("a filter change that answers late still never commits into the new list", async () => {
    const { store } = openStore()
    const stale = Promise.withResolvers<{
      data: TestConversation[]
      nextCursor: string | null
    }>()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementationOnce(
      () => stale.promise,
    )
    const load = store.getState().loadMoreConversations("ws-1")

    store.getState().setFilters({ tags: ["unread"] })
    stale.resolve({
      data: [makeConversation("stale", stamp)],
      nextCursor: null,
    })
    await load

    expect(idsOf(store)).toEqual(["open"])
  })
})

describe("chat store: a conversation lookup that finishes after the list changed", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  const startOpening = () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { tagIds: ["7"] },
      conversations: [makeConversation("a", at(10))] as never,
    })
    const lookup = Promise.withResolvers<{ data: TestConversation }>()
    mockFindConversationAuthenticatedAPI.mockImplementationOnce(
      () => lookup.promise,
    )
    const opened = store.getState().openConversation("ws-1", "x")
    return { store, lookup, opened }
  }

  test("a row the new list lists is selected as that row, not kept as a retained copy", async () => {
    const { store, lookup, opened } = startOpening()
    store.getState().setFilters({ tagIds: ["8"] })
    mockConversationPage([
      makeConversation("x", at(30)),
      makeConversation("b", at(20)),
    ])
    await store.getState().loadMoreConversations("ws-1")

    lookup.resolve({ data: makeConversation("x", at(5)) })
    await opened

    expect(idsOf(store).filter((id) => id === "x")).toHaveLength(1)
    expect(store.getState()).toMatchObject({
      activeConversationId: "x",
      retainedConversationId: null,
    })
    expect(selectListedConversationCount(store.getState())).toBe(2)
    // The server's copy of the list is the one shown, not the lookup's older one.
    expect(store.getState().conversations[0].lastActivityAt).toEqual(at(30))

    store.getState().setActiveConversationId("b")
    expect(idsOf(store)).toContain("x")
  })

  test("a row the new list does not list is kept under the new filters, as any opened conversation is", async () => {
    const { store, lookup, opened } = startOpening()
    store.getState().setFilters({ tagIds: ["8"] })
    mockConversationPage([makeConversation("b", at(20))])
    await store.getState().loadMoreConversations("ws-1")

    lookup.resolve({ data: makeConversation("x", at(5)) })
    await opened

    expect(store.getState().retainedConversationId).toBe("x")
    expect(selectListedConversationCount(store.getState())).toBe(1)
  })
})

describe("chat store: a surfaced conversation whose lookup finishes late", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)
  const startBubbling = () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { tagIds: ["7"] },
      conversations: [makeConversation("a", at(10))] as never,
    })
    const lookup = Promise.withResolvers<{ data: TestConversation }>()
    mockFindConversationAuthenticatedAPI.mockImplementationOnce(
      () => lookup.promise,
    )
    const bubbled = store.getState().bubbleConversationToTop("ws-1", "x")
    return { store, lookup, bubbled }
  }

  test("is not put into a list that was reset meanwhile", async () => {
    const { store, lookup, bubbled } = startBubbling()
    store.getState().resetState()

    lookup.resolve({ data: makeConversation("x", at(5)) })
    await bubbled

    expect(idsOf(store)).toEqual([])
  })

  test("shows the list's own copy when the list now holds it", async () => {
    const { store, lookup, bubbled } = startBubbling()
    store.setState({
      conversations: [
        makeConversation("a", at(10)),
        makeConversation("x", at(30)),
      ] as never,
    })

    lookup.resolve({ data: makeConversation("x", at(5)) })
    await bubbled

    expect(idsOf(store)).toEqual(["x", "a"])
    expect(store.getState().conversations[0].lastActivityAt).toEqual(at(30))
  })
})

describe("chat store: a reset invalidates what was asked before it", () => {
  test("a reset with the same filters gives the list a new filters object, equal in content", () => {
    const store = createChatStore()
    store.setState({ filters: { resolution: "closed" } })
    const before = store.getState().filters

    store.getState().resetState()

    expect(store.getState().filters).toEqual(before)
    expect(store.getState().filters).not.toBe(before)
  })

  test("setFilters with the object already in force still starts a new list identity", () => {
    const store = createChatStore()
    const filters = { tagIds: ["7"] }
    store.getState().setFilters(filters)
    const first = store.getState().filters

    store.getState().setFilters(filters)

    expect(store.getState().filters).not.toBe(first)
  })
})

describe("chat store: a list of exactly one page gains its next page", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const row = (id: string, seconds: number) =>
    ({
      ...makeConversation(id, at(seconds)),
      contactRepliedAt: at(seconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  const cases = [
    {
      name: "waiting longest",
      filters: { replyState: "unreplied", order: "waitingLongest" },
      tailSeconds: 9,
    },
    // The last page holds the oldest activity.
    { name: "recent activity", filters: { tagIds: ["7"] }, tailSeconds: 0 },
  ] as const
  const starts = ["seeded by the server", "loaded by the browser"] as const

  test.each(
    cases.flatMap((order) => starts.map((start) => [order, start] as const)),
  )("%o, first page %s: the head's next cursor is adopted", async (order, start) => {
    const store = createChatStore()
    const page = [row("1", 1), row("2", 2)]
    if (start === "seeded by the server") {
      store.setState({
        isFirstLoadConversation: false,
        filters: order.filters as never,
        conversations: page as never,
        nextCursorConversation: null,
      })
    } else {
      store.setState({ filters: order.filters as never })
      mockConversationPage(page as never)
      await store.getState().loadMoreConversations("ws-1")
    }
    expect(store.getState().nextCursorConversation).toBeNull()
    mockListConversationsByPOSTAuthenticatedAPI.mockReset()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      ({ cursor }: { cursor: string }) =>
        Promise.resolve(
          cursor === ""
            ? { data: page, nextCursor: "cursor-1" }
            : { data: [row("9", order.tailSeconds)], nextCursor: null },
        ),
    )

    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(store.getState().nextCursorConversation).toBe("cursor-1"),
    )
    await store.getState().loadMoreConversations("ws-1")

    expect(idsOf(store)).toEqual(["1", "2", "9"])
    expect(store.getState().nextCursorConversation).toBeNull()
  })

  test("a head's next cursor never replaces the cursor of a deeper page", async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { tagIds: ["7"] },
      conversations: [row("2", 2), row("1", 1)] as never,
      nextCursorConversation: "cursor-1",
    })
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      ({ cursor }: { cursor: string }) =>
        Promise.resolve(
          cursor === "cursor-1"
            ? { data: [row("0", 0)], nextCursor: null }
            : { data: [row("2", 2), row("1", 1)], nextCursor: "cursor-1" },
        ),
    )
    await store.getState().loadMoreConversations("ws-1")
    expect(store.getState().nextCursorConversation).toBeNull()
    mockListConversationsByPOSTAuthenticatedAPI.mockClear()

    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalledTimes(
        2,
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.getState().nextCursorConversation).toBeNull()
    expect(
      mockListConversationsByPOSTAuthenticatedAPI.mock.calls[1][0],
    ).toMatchObject({ cursor: "cursor-1" })
  })

  describe("a head refresh after a failed first page", () => {
    const failFirstPage = async (
      store: ReturnType<typeof createChatStore>,
      filters: Record<string, unknown>,
    ) => {
      store.setState({ filters: filters as never })
      mockListConversationsByPOSTAuthenticatedAPI.mockReset()
      mockListConversationsByPOSTAuthenticatedAPI.mockRejectedValueOnce(
        new Error("boom"),
      )
      await store
        .getState()
        .loadMoreConversations("ws-1")
        .catch(() => undefined)
      expect(store.getState().conversationListFailure).not.toBeNull()
      expect(store.getState().nextCursorConversation).toBeNull()
    }
    const refreshHead = async (
      store: ReturnType<typeof createChatStore>,
      page: { data: TestConversation[]; nextCursor: string | null },
    ) => {
      mockListConversationsByPOSTAuthenticatedAPI.mockReset()
      mockListConversationsByPOSTAuthenticatedAPI.mockResolvedValue(page)
      store.getState().scheduleConversationHeadRefresh("ws-1")
      await vi.waitFor(() =>
        expect(store.getState().conversations.length).toBeGreaterThan(0),
      )
    }

    test("a head that adopts a next cursor clears the failure", async () => {
      const store = createChatStore()
      await failFirstPage(store, { tagIds: ["7"] })

      await refreshHead(store, { data: [row("1", 1)], nextCursor: "cursor-1" })

      expect(store.getState().nextCursorConversation).toBe("cursor-1")
      expect(store.getState().conversationListFailure).toBeNull()
    })

    test("a head that is the whole list clears the failure", async () => {
      const store = createChatStore()
      await failFirstPage(store, { tagIds: ["7"] })

      await refreshHead(store, { data: [row("1", 1)], nextCursor: null })

      expect(store.getState().conversationListFailure).toBeNull()
    })

    test("a head that is the whole list and empty clears the failure", async () => {
      const store = createChatStore()
      await failFirstPage(store, { tagIds: ["7"] })
      mockListConversationsByPOSTAuthenticatedAPI.mockReset()
      mockListConversationsByPOSTAuthenticatedAPI.mockResolvedValue({
        data: [],
        nextCursor: null,
      })

      store.getState().scheduleConversationHeadRefresh("ws-1")
      await vi.waitFor(() =>
        expect(store.getState().conversationListFailure).toBeNull(),
      )
    })

    test("a head whose cursor is not adopted (no membership filter) keeps the failure", async () => {
      const store = createChatStore()
      await failFirstPage(store, {})

      await refreshHead(store, { data: [row("1", 1)], nextCursor: "cursor-1" })

      expect(store.getState().nextCursorConversation).toBeNull()
      expect(store.getState().conversationListFailure).not.toBeNull()
    })
  })

  test("a list without a membership filter keeps its end", async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      conversations: [row("1", 1)] as never,
      nextCursorConversation: null,
    })
    mockConversationPage([row("1", 1)] as never, "cursor-1")

    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalled(),
    )
    await Promise.resolve()

    expect(store.getState().nextCursorConversation).toBeNull()
  })
})

describe("chat store: only a row whose own sort key changed is re-placed", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const waiting = (id: string, repliedSeconds: number) =>
    ({
      ...makeConversation(id, at(repliedSeconds)),
      contactRepliedAt: at(repliedSeconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)
  /** The open row P is pinned above rows whose keys sort before its own. */
  const pinnedStore = () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { replyState: "unreplied", order: "waitingLongest" },
      activeConversationId: "P",
      retainedConversationId: "P",
      conversations: [
        waiting("P", 50),
        waiting("A", 10),
        waiting("B", 20),
        waiting("C", 30),
      ] as never,
    })
    return store
  }

  test("a message for another row leaves the pinned row where it is and places the moved row by order", () => {
    const store = pinnedStore()

    store.getState().handleNewMessages([makeMessage("A", at(40)) as never])

    expect(idsOf(store)).toEqual(["P", "B", "C", "A"])
  })

  test("a message that does not move the row's key re-sorts nothing", () => {
    const store = pinnedStore()

    store.getState().updateConversationViaMessage({
      ...makeMessage("B", at(41)),
      messageType: "outgoing",
    } as never)

    expect(idsOf(store)).toEqual(["P", "A", "B", "C"])
  })

  test("a membership answer that moves another row's key leaves the pinned row where it is", () => {
    const store = pinnedStore()

    store
      .getState()
      .applyMembership(
        ["B"],
        [{ id: "B", lastActivityAt: at(45), contactRepliedAt: at(45) }],
      )

    expect(idsOf(store)).toEqual(["P", "A", "C", "B"])
  })
})

describe("chat store: list requests that overlap a membership check", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const row = (id: string, seconds: number) =>
    ({
      ...makeConversation(id, at(seconds)),
      contactRepliedAt: at(seconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)
  type Page = { data: ReturnType<typeof row>[]; nextCursor: string | null }

  /** Two pages loaded to the end; the head answer is held until `head.resolve`. */
  const scrolledToTheEnd = async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { tagIds: ["7"] },
      conversations: [row("30", 30)] as never,
      nextCursorConversation: "cursor-1",
    })
    mockConversationPage([row("10", 10)] as never)
    await store.getState().loadMoreConversations("ws-1")
    mockListConversationsByPOSTAuthenticatedAPI.mockReset()
    return store
  }
  const holdHead = (tail: Page) => {
    const head = Promise.withResolvers<Page>()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      ({ cursor }: { cursor: string }) =>
        cursor === "" ? head.promise : Promise.resolve(tail),
    )
    return head
  }
  const firstPage: Page = { data: [row("30", 30)], nextCursor: "cursor-1" }

  test("a check answered before the tail was sent cannot hide what the tail lists", async () => {
    const store = await scrolledToTheEnd()
    const head = holdHead({
      data: [row("10", 10), row("5", 5)],
      nextCursor: null,
    })
    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalled(),
    )
    const sentAt = store.getState().beginMembershipCheck()
    store.getState().applyMembership(["5"], [], sentAt)
    store.getState().endMembershipCheck(sentAt)

    head.resolve(firstPage)

    await vi.waitFor(() => expect(idsOf(store)).toContain("5"))
  })

  test("a check answered after the tail listed a row cannot remove it", async () => {
    const store = await scrolledToTheEnd()
    const head = holdHead({
      data: [row("10", 10), row("5", 5)],
      nextCursor: null,
    })
    store.getState().scheduleConversationHeadRefresh("ws-1")
    await vi.waitFor(() =>
      expect(mockListConversationsByPOSTAuthenticatedAPI).toHaveBeenCalled(),
    )
    const sentAt = store.getState().beginMembershipCheck()

    head.resolve(firstPage)
    await vi.waitFor(() => expect(idsOf(store)).toContain("5"))
    store.getState().applyMembership(["5"], [], sentAt)
    store.getState().endMembershipCheck(sentAt)

    expect(idsOf(store)).toContain("5")
  })
})

describe("chat store: a page that answers after the list moved on", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const waiting = (id: string, seconds: number) =>
    ({
      ...makeConversation(id, at(seconds)),
      contactRepliedAt: at(seconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  test("rows of the page go where the order puts them, not after rows that advanced", async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { replyState: "unreplied", order: "waitingLongest" },
      conversations: [waiting("A", 10), waiting("B", 20)] as never,
      nextCursorConversation: "cursor-1",
    })
    const page = Promise.withResolvers<{
      data: ReturnType<typeof waiting>[]
      nextCursor: null
    }>()
    mockListConversationsByPOSTAuthenticatedAPI.mockImplementation(
      () => page.promise,
    )
    const loading = store.getState().loadMoreConversations("ws-1")
    store.getState().handleNewMessages([makeMessage("A", at(50)) as never])
    expect(idsOf(store)).toEqual(["B", "A"])

    page.resolve({
      data: [waiting("C", 30), waiting("D", 40)],
      nextCursor: null,
    })
    await loading

    expect(idsOf(store)).toEqual(["B", "C", "D", "A"])
  })

  test("the open row pinned on top stays on top when an older page arrives", async () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      activeConversationId: "P",
      conversations: [
        makeConversation("P", at(5)),
        makeConversation("30", at(30)),
        makeConversation("20", at(20)),
      ] as never,
      nextCursorConversation: "cursor-1",
    })
    mockConversationPage([makeConversation("10", at(10))] as never)

    await store.getState().loadMoreConversations("ws-1")

    expect(idsOf(store)).toEqual(["P", "30", "20", "10"])
  })
})

describe("chat store: a membership answer re-places only a row whose key changed", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const waiting = (id: string, repliedSeconds: number) =>
    ({
      ...makeConversation(id, at(repliedSeconds)),
      contactRepliedAt: at(repliedSeconds),
    }) as TestConversation & { contactRepliedAt: Date }

  test("a newer activity time alone leaves a surfaced row on top under waitingLongest", () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { replyState: "unreplied", order: "waitingLongest" },
      conversations: [waiting("P", 30), waiting("B", 20)] as never,
    })

    store
      .getState()
      .applyMembership(
        ["P"],
        [{ id: "P", lastActivityAt: at(40), contactRepliedAt: at(30) }],
      )

    expect(
      store.getState().conversations.map((conversation) => conversation.id),
    ).toEqual(["P", "B"])
    expect(store.getState().conversations[0].lastActivityAt).toEqual(at(40))
  })
})

describe("chat store: contactRepliedAt only moves forward on an incoming message", () => {
  const at = (seconds: number) => new Date(2026, 11, 10, 12, 0, seconds)
  const waiting = (id: string, repliedSeconds: number) =>
    ({
      ...makeConversation(id, at(repliedSeconds)),
      contactRepliedAt: at(repliedSeconds),
    }) as TestConversation & { contactRepliedAt: Date }
  const waitingStore = () => {
    const store = createChatStore()
    store.setState({
      isFirstLoadConversation: false,
      filters: { replyState: "unreplied", order: "waitingLongest" },
      conversations: [
        waiting("B", 20),
        waiting("A", 30),
        waiting("C", 35),
      ] as never,
    })
    return store
  }
  const idsOf = (store: ReturnType<typeof createChatStore>) =>
    store.getState().conversations.map((conversation) => conversation.id)

  test("a delayed older message does not move the row", () => {
    const store = waitingStore()

    store.getState().handleNewMessages([makeMessage("A", at(10)) as never])

    expect(idsOf(store)).toEqual(["B", "A", "C"])
    expect(store.getState().conversations[1].contactRepliedAt).toEqual(at(30))
  })

  test("a newer message moves the row", () => {
    const store = waitingStore()

    store.getState().handleNewMessages([makeMessage("A", at(50)) as never])

    expect(idsOf(store)).toEqual(["B", "C", "A"])
  })

  test("a reply by the business leaves the waiting key alone", () => {
    const store = waitingStore()

    store
      .getState()
      .handleNewMessages([makeOutgoingMessage("A", at(60), "user") as never])

    expect(idsOf(store)).toEqual(["B", "A", "C"])
    expect(store.getState().conversations[1].contactRepliedAt).toEqual(at(30))
  })
})

describe("loadActivePost across conversation changes", () => {
  type Post = { id: string }
  const commentThread = (id: string) => ({
    ...makeConversation(id, new Date("2026-01-01T00:00:00Z")),
    sourceId: `post-of-${id}`,
    contactInboxes: [{ inboxId: "inbox-1", channel: "messenger" }],
  })
  const directChat = {
    ...makeConversation("direct", new Date("2026-01-01T00:00:00Z")),
    sourceId: null,
    contactInboxes: [{ inboxId: "inbox-1", channel: "messenger" }],
  }
  const deferredPost = () => {
    let resolve: (post: Post) => void = () => undefined
    const promise = new Promise<Post>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }
  const storeOf = () =>
    createChatStore({
      conversations: [
        commentThread("A"),
        commentThread("B"),
        directChat,
      ] as never,
      activeConversationId: "A",
    })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("never looks up a post for a review thread", async () => {
    const store = createChatStore({
      conversations: [
        {
          ...commentThread("R"),
          sourceId: "review:11640681410281472",
        },
      ] as never,
      activeConversationId: "R",
    })

    await store.getState().loadActivePost("ws-1")

    expect(mockGetPostDetailsAuthenticatedAPI).not.toHaveBeenCalled()
    expect(store.getState().activePost).toBeNull()
  })

  test("drops the previous thread's post while the next one loads", async () => {
    const store = storeOf()
    mockGetPostDetailsAuthenticatedAPI.mockResolvedValueOnce({ id: "post-A" })
    await store.getState().loadActivePost("ws-1")
    expect(store.getState().activePost).toEqual({ id: "post-A" })

    const pendingB = deferredPost()
    mockGetPostDetailsAuthenticatedAPI.mockReturnValueOnce(pendingB.promise)
    store.setState({ activeConversationId: "B" })
    const loading = store.getState().loadActivePost("ws-1")
    expect(store.getState().activePost).toBeNull()

    pendingB.resolve({ id: "post-B" })
    await loading
    expect(store.getState().activePost).toEqual({ id: "post-B" })
  })

  test("a slow answer for the previous thread never replaces the current post", async () => {
    const store = storeOf()
    const slowA = deferredPost()
    mockGetPostDetailsAuthenticatedAPI.mockReturnValueOnce(slowA.promise)
    const loadingA = store.getState().loadActivePost("ws-1")

    store.setState({ activeConversationId: "B" })
    mockGetPostDetailsAuthenticatedAPI.mockResolvedValueOnce({ id: "post-B" })
    await store.getState().loadActivePost("ws-1")
    slowA.resolve({ id: "post-A" })
    await loadingA

    expect(store.getState().activePost).toEqual({ id: "post-B" })
  })

  test("a late error of an earlier request for the same thread keeps its loaded post", async () => {
    const store = storeOf()
    let rejectA1: (error: Error) => void = () => undefined
    mockGetPostDetailsAuthenticatedAPI.mockReturnValueOnce(
      new Promise<Post>((_resolve, reject) => {
        rejectA1 = reject
      }),
    )
    const firstA = store.getState().loadActivePost("ws-1")

    store.setState({ activeConversationId: "B" })
    mockGetPostDetailsAuthenticatedAPI.mockResolvedValueOnce({ id: "post-B" })
    await store.getState().loadActivePost("ws-1")

    store.setState({ activeConversationId: "A" })
    mockGetPostDetailsAuthenticatedAPI.mockResolvedValueOnce({ id: "post-A" })
    await store.getState().loadActivePost("ws-1")
    expect(store.getState().activePost).toEqual({ id: "post-A" })

    rejectA1(new Error("provider down"))
    await firstA
    expect(store.getState().activePost).toEqual({ id: "post-A" })
  })

  test("an answer that arrives after switching to a direct chat is dropped", async () => {
    const store = storeOf()
    const slowA = deferredPost()
    mockGetPostDetailsAuthenticatedAPI.mockReturnValueOnce(slowA.promise)
    const loadingA = store.getState().loadActivePost("ws-1")

    store.setState({ activeConversationId: "direct" })
    await store.getState().loadActivePost("ws-1")
    slowA.resolve({ id: "post-A" })
    await loadingA

    expect(store.getState().activePost).toBeNull()
  })
})

describe("chat store: reopening an already loaded review conversation", () => {
  const reviewRow = (id: string, deletedAt: Date | null = null) => ({
    ...makeConversation(id, new Date("2026-01-01T00:00:00Z")),
    sourceId: `review:${id}`,
    review: { id, deletedAt, inboxConnected: true },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    setConversationUrl(null)
  })

  test("a review removed while its thread was not open shows as removed once it is selected again", async () => {
    const store = createChatStore()
    store.setState({ conversations: [reviewRow("rev-1")] as never })
    const removedAt = new Date("2026-01-02T00:00:00Z")
    mockFindConversationAuthenticatedAPI.mockResolvedValue({
      data: reviewRow("rev-1", removedAt),
    })

    store.getState().setActiveConversationId("rev-1")
    await store.getState().refreshLoadedReview("ws-1", "rev-1")

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "rev-1",
    })
    expect(
      (store.getState().conversations[0] as unknown as TestReviewRow).review
        .deletedAt,
    ).toEqual(removedAt)
  })

  test("a conversation that is not a review is not read again", async () => {
    const store = createChatStore()
    store.setState({
      conversations: [
        makeConversation("conv-1", new Date("2026-01-01T00:00:00Z")),
      ] as never,
    })

    store.getState().setActiveConversationId("conv-1")
    await store.getState().refreshLoadedReview("ws-1", "conv-1")

    expect(mockFindConversationAuthenticatedAPI).not.toHaveBeenCalled()
  })

  test("an answer that arrives after another conversation was opened is dropped", async () => {
    const store = createChatStore()
    store.setState({
      conversations: [
        reviewRow("rev-1"),
        makeConversation("conv-2", new Date("2026-01-01T00:00:00Z")),
      ] as never,
    })
    let answer: (value: unknown) => void = () => undefined
    mockFindConversationAuthenticatedAPI.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )

    store.getState().setActiveConversationId("rev-1")
    const pending = store.getState().refreshLoadedReview("ws-1", "rev-1")
    store.getState().setActiveConversationId("conv-2")
    answer({ data: reviewRow("rev-1", new Date("2026-01-02T00:00:00Z")) })
    await pending

    expect(
      (store.getState().conversations[0] as unknown as TestReviewRow).review
        .deletedAt,
    ).toBeNull()
  })

  test("a selection read and a realtime read of one review never overwrite each other out of order", async () => {
    const store = createChatStore()
    store.setState({ conversations: [reviewRow("rev-1")] as never })
    const answers: ((value: unknown) => void)[] = []
    mockFindConversationAuthenticatedAPI.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve)
        }),
    )

    store.getState().setActiveConversationId("rev-1")
    // selection read starts, then a realtime event (the review was removed)
    const selection = store.getState().refreshLoadedReview("ws-1", "rev-1")
    const realtime = store.getState().refreshLoadedReview("ws-1", "rev-1")
    expect(answers).toHaveLength(1)

    answers[0]?.({ data: reviewRow("rev-1", null) })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    const removedAt = new Date("2026-01-03T00:00:00Z")
    answers[1]?.({ data: reviewRow("rev-1", removedAt) })
    await Promise.all([selection, realtime])

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledTimes(2)
    expect(
      (store.getState().conversations[0] as unknown as TestReviewRow).review
        .deletedAt,
    ).toEqual(removedAt)
  })

  test("a new store (the inbox opened again) does not join a read of the previous store", async () => {
    const answers: ((value: unknown) => void)[] = []
    mockFindConversationAuthenticatedAPI.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve)
        }),
    )
    const first = createChatStore()
    first.setState({ conversations: [reviewRow("rev-1")] as never })
    first.getState().setActiveConversationId("rev-1")
    const firstRead = first.getState().refreshLoadedReview("ws-1", "rev-1")

    const second = createChatStore()
    second.setState({ conversations: [reviewRow("rev-1")] as never })
    second.getState().setActiveConversationId("rev-1")
    const secondRead = second.getState().refreshLoadedReview("ws-1", "rev-1")

    expect(answers).toHaveLength(2)
    const removedAt = new Date("2026-01-03T00:00:00Z")
    for (const answer of answers) {
      answer({ data: reviewRow("rev-1", removedAt) })
    }
    await Promise.all([firstRead, secondRead])

    expect(
      (second.getState().conversations[0] as unknown as TestReviewRow).review
        .deletedAt,
    ).toEqual(removedAt)
  })

  test("requests that arrive during a read are served by one more read, not one each", async () => {
    const store = createChatStore()
    store.setState({ conversations: [reviewRow("rev-1")] as never })
    mockFindConversationAuthenticatedAPI.mockResolvedValue({
      data: reviewRow("rev-1"),
    })

    store.getState().setActiveConversationId("rev-1")
    await Promise.all([
      store.getState().refreshLoadedReview("ws-1", "rev-1"),
      store.getState().refreshLoadedReview("ws-1", "rev-1"),
      store.getState().refreshLoadedReview("ws-1", "rev-1"),
    ])

    expect(mockFindConversationAuthenticatedAPI).toHaveBeenCalledTimes(2)
  })

  test("a failed read keeps the loaded copy", async () => {
    const store = createChatStore()
    store.setState({ conversations: [reviewRow("rev-1")] as never })
    mockFindConversationAuthenticatedAPI.mockRejectedValue(new Error("down"))

    store.getState().setActiveConversationId("rev-1")
    await store.getState().refreshLoadedReview("ws-1", "rev-1")

    expect(
      (store.getState().conversations[0] as unknown as TestReviewRow).review
        .deletedAt,
    ).toBeNull()
    expect(loggerWarnMock).toHaveBeenCalled()
  })
})

type TestReviewRow = { review: { deletedAt: Date | null } }

describe("leaving a conversation whose draft would be lost", () => {
  const OLDER_COMMENT_ID = "msg-0"

  const seed = (
    replyToMessageId: string | null,
    text = "typed",
  ): ReturnType<typeof createChatStore> => {
    const store = createChatStore()
    // 25 loaded messages, oldest first: msg-0 is older than the newest 20.
    const messages = Array.from({ length: 25 }, (_, index) =>
      makeMessage("conv-1", new Date(2026, 0, 1, 0, index), `msg-${index}`),
    )
    store.setState({
      conversations: [
        makeConversation("conv-1", new Date()),
        makeConversation("conv-2", new Date()),
      ] as never,
      activeConversationId: "conv-1",
      messagesConversationId: "conv-1",
      messages: messages as never,
    })
    useComposerDraftStore.getState().reset()
    useComposerDraftStore
      .getState()
      .setDraft(
        "conv-1",
        setReplyDestination(
          setDraftText(createComposerDraft(), text),
          replyToMessageId === null
            ? null
            : { replyToMessageId, isPrivateReply: false },
        ),
      )
    return store
  }

  test("opening evidence honors the draft guard and retains the target only after confirmation", async () => {
    const store = seed(OLDER_COMMENT_ID)
    const {
      beginEvidence,
      openEvidence,
      cancelConversationSwitch,
      setActiveConversationId,
    } = store.getState()
    const target = {
      workspaceId: "ws-1",
      conversationId: "conv-2",
      messageId: "evidence",
    }
    await openEvidence({ ...target, nonce: beginEvidence() })
    expect(store.getState().activeConversationId).toBe("conv-1")
    expect(store.getState().pendingConversationSwitch?.targetId).toBe("conv-2")
    cancelConversationSwitch()
    expect(store.getState().evidenceTarget).toBeNull()
    await openEvidence({ ...target, nonce: beginEvidence() })
    setActiveConversationId("conv-2", { discardDraft: true })
    expect(store.getState().evidenceTarget).toMatchObject(target)
    expect(store.getState().activeConversationId).toBe("conv-2")
  })

  test("asks first when the replied comment is older than the first page", () => {
    const store = seed(OLDER_COMMENT_ID)

    const switched = store.getState().setActiveConversationId("conv-2")

    expect(switched).toBe(false)
    expect(store.getState().activeConversationId).toBe("conv-1")
    expect(store.getState().pendingConversationSwitch).toEqual({
      targetId: "conv-2",
    })
  })

  test("asks before closing the conversation too", () => {
    const store = seed(OLDER_COMMENT_ID)

    expect(store.getState().setActiveConversationId(null)).toBe(false)
    expect(store.getState().pendingConversationSwitch).toEqual({
      targetId: null,
    })
  })

  test("cancelling keeps the conversation", () => {
    const store = seed(OLDER_COMMENT_ID)
    store.getState().setActiveConversationId("conv-2")

    store.getState().cancelConversationSwitch()

    expect(store.getState().pendingConversationSwitch).toBeNull()
    expect(store.getState().activeConversationId).toBe("conv-1")
  })

  test("confirming switches", () => {
    const store = seed(OLDER_COMMENT_ID)

    const switched = store
      .getState()
      .setActiveConversationId("conv-2", { discardDraft: true })

    expect(switched).toBe(true)
    expect(store.getState().activeConversationId).toBe("conv-2")
    expect(store.getState().pendingConversationSwitch).toBeNull()
  })

  test("switches without asking when the replied comment is recent", () => {
    const store = seed("msg-10")

    expect(store.getState().setActiveConversationId("conv-2")).toBe(true)
    expect(store.getState().activeConversationId).toBe("conv-2")
    expect(store.getState().pendingConversationSwitch).toBeNull()
  })

  test("switches without asking when the draft replies to nothing", () => {
    const store = seed(null)

    expect(store.getState().setActiveConversationId("conv-2")).toBe(true)
    expect(store.getState().pendingConversationSwitch).toBeNull()
  })
})

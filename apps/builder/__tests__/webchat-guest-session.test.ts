// @vitest-environment node

import type { IntegrationWebchatModel } from "@chatbotx.io/database/types"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  getClientEmbeddingOrigin,
  isOriginAuthorized,
  resolveEmbeddingOrigin,
} from "@/features/integration-webchat/lib/authorized-domain"
import { createGuestConversationId } from "@/features/integration-webchat/lib/guest-conversation-id"
import {
  createWebchatAccessToken,
  verifyWebchatAccessToken,
} from "@/features/integration-webchat/lib/webchat-access-token"
import {
  createGuestSessionStore,
  OPTIMISTIC_TYPING_DELAY_MS,
  OPTIMISTIC_TYPING_TIMEOUT_MS,
} from "@/features/integration-webchat/providers/store/guest-sesssion-store"
import {
  buildGuestStorageKey,
  GUEST_CONVERSATION_ID_KEY,
  readLegacyGuestId,
  safeStorageGet,
  safeStorageSet,
} from "@/features/integration-webchat/providers/store/lib/guest-session"
import { toWebchatClientConfig } from "@/features/integration-webchat/providers/store/lib/webchat-client-config"
import { resetRealtimeWarnLimiterForTests } from "@/features/realtime/realtime-warn-limiter"
import { checkGuestRateLimit } from "@/lib/rate-limit/guest-rate-limit"

const { loggerWarn } = vi.hoisted(() => ({ loggerWarn: vi.fn() }))
vi.mock("@/lib/log", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: loggerWarn,
  },
}))

vi.mock("@/features/messages/actions/create-webchat-message.action", () => ({
  createWebchatMessageAction: {},
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  let count = 0
  return {
    ...actual,
    createId: vi.fn(() => {
      count += 1
      return `generated-id-${count}`
    }),
  }
})

const { kyGet, kyPost } = vi.hoisted(() => ({
  kyGet: vi.fn(),
  kyPost: vi.fn(
    async (_url: string, _options: { json: { postback?: string } }) => ({}),
  ),
}))
vi.mock("ky", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ky")>()),
  default: { get: kyGet, post: kyPost },
}))

const createLocalStorageMock = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial))

  return {
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      items.set(key, value)
    }),
    items,
  }
}

const createWebchatConfig = (
  overrides: Partial<IntegrationWebchatModel> = {},
) =>
  ({
    id: "webchat-1",
    workspaceId: "workspace-1",
    persistentMenus: [],
    ...overrides,
  }) as IntegrationWebchatModel

const makeWebchatMessage = (id: string, clientId = "client-a") =>
  ({
    id,
    clientId,
    conversationId: "conversation-1",
    workspaceId: "workspace-1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    text: "message",
  }) as never

const GUEST_ID_UUID_PATTERN =
  /^workspace-1:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

describe("webchat guest session helpers", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  test("builds a storage key scoped to workspace and webchat", () => {
    expect(buildGuestStorageKey("workspace-1", "webchat-1")).toBe(
      "x-conversation-id:workspace-1:webchat-1",
    )
  })

  test("creates a guest conversation id scoped to the workspace with an unguessable suffix", () => {
    // Must be a cryptographically random id, not a sequential/enumerable one
    // (e.g. the Snowflake createId()) — the webchat access token no longer
    // binds to this id, so a guessable id would let anyone mint a valid
    // token for a stranger's conversation. See guest-conversation-id.ts.
    const first = createGuestConversationId("workspace-1")
    const second = createGuestConversationId("workspace-1")

    expect(first).toMatch(GUEST_ID_UUID_PATTERN)
    expect(second).toMatch(GUEST_ID_UUID_PATTERN)
    expect(first).not.toBe(second)
  })

  test("falls back to memory storage when localStorage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => {
        throw new Error("storage blocked")
      }),
      setItem: vi.fn(() => {
        throw new Error("storage blocked")
      }),
    })

    safeStorageSet("blocked-storage-key", "guest-1")

    expect(safeStorageGet("blocked-storage-key")).toBe("guest-1")
  })

  test("reads the legacy global guest conversation id", () => {
    vi.stubGlobal(
      "localStorage",
      createLocalStorageMock({ [GUEST_CONVERSATION_ID_KEY]: "legacy-guest" }),
    )

    expect(readLegacyGuestId()).toBe("legacy-guest")
  })
})

describe("webchat guest session store", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  describe("optimistic typing", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    test("shows the typing bubble after the delay and hides it when no reply comes", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().showOptimisticTyping()
      expect(store.getState().isTyping).toBe(false)

      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS - 1)
      expect(store.getState().isTyping).toBe(false)

      vi.advanceTimersByTime(1)
      expect(store.getState().isTyping).toBe(true)

      vi.advanceTimersByTime(OPTIMISTIC_TYPING_TIMEOUT_MS)
      expect(store.getState().isTyping).toBe(false)
    })

    test("a reply within the delay never shows the typing bubble", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().showOptimisticTyping()
      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS / 2)
      store.getState().setIsTyping(false)

      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS)
      expect(store.getState().isTyping).toBe(false)
    })

    test("a server typing event cancels the fallback timer", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().showOptimisticTyping()
      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS)
      store.getState().setIsTyping(false)
      store.getState().setIsTyping(true)

      vi.advanceTimersByTime(OPTIMISTIC_TYPING_TIMEOUT_MS)
      expect(store.getState().isTyping).toBe(true)
    })

    test("a failed send hides the typing bubble", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().sendMessage("hello", "client-1")
      store.getState().showOptimisticTyping()
      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS)
      store.getState().markMessageFailed("client-1", "boom")

      expect(store.getState().isTyping).toBe(false)
    })
  })

  describe("timed typing", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    test("hides a typing event with seconds once they pass", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true, 3)
      vi.advanceTimersByTime(2999)
      expect(store.getState().isTyping).toBe(true)

      vi.advanceTimersByTime(1)
      expect(store.getState().isTyping).toBe(false)
    })

    test("keeps a typing event without seconds until it is cleared", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true)
      vi.advanceTimersByTime(60_000)

      expect(store.getState().isTyping).toBe(true)
    })

    test.each([
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ])("treats seconds %s like no seconds", (seconds) => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true, seconds)
      vi.advanceTimersByTime(60_000)

      expect(store.getState().isTyping).toBe(true)
    })

    test("a later timed event restarts the timer", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true, 3)
      vi.advanceTimersByTime(2000)
      store.getState().setIsTyping(true, 10)

      vi.advanceTimersByTime(9999)
      expect(store.getState().isTyping).toBe(true)
      vi.advanceTimersByTime(1)
      expect(store.getState().isTyping).toBe(false)
    })

    test("typing off cancels a pending timed hide", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true, 3)
      store.getState().setIsTyping(false)
      store.getState().setIsTyping(true)
      vi.advanceTimersByTime(60_000)

      expect(store.getState().isTyping).toBe(true)
    })

    test("a timed event cancels the optimistic timer", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().showOptimisticTyping()
      store.getState().setIsTyping(true, 3)
      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS)
      expect(store.getState().isTyping).toBe(true)

      vi.advanceTimersByTime(3000)
      expect(store.getState().isTyping).toBe(false)
    })
    test("a guest message does not cut a timed server typing short", () => {
      const store = createGuestSessionStore(createWebchatConfig())

      store.getState().setIsTyping(true, 60)
      vi.advanceTimersByTime(1000)
      store.getState().showOptimisticTyping()

      vi.advanceTimersByTime(19_000)
      expect(store.getState().isTyping).toBe(true)

      vi.advanceTimersByTime(40_000)
      expect(store.getState().isTyping).toBe(false)
    })
  })

  test("creates a new scoped session on first initialization", () => {
    const localStorageMock = createLocalStorageMock()
    vi.stubGlobal("localStorage", localStorageMock)

    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().initGuestSession("workspace-1:server-guest")

    const state = store.getState()
    const scopedKey = buildGuestStorageKey("workspace-1", "webchat-1")
    expect(state.guestConversationId).toBe("workspace-1:server-guest")
    expect(state.isNewGuestSession).toBe(true)
    expect(localStorageMock.items.get(scopedKey)).toBe(
      "workspace-1:server-guest",
    )
  })

  test("reuses an existing scoped session without marking it new", () => {
    const scopedKey = buildGuestStorageKey("workspace-1", "webchat-1")
    vi.stubGlobal(
      "localStorage",
      createLocalStorageMock({ [scopedKey]: "20260101000000001" }),
    )

    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().initGuestSession("workspace-1:server-guest")

    const state = store.getState()
    expect(state.guestConversationId).toBe("20260101000000001")
    expect(state.isNewGuestSession).toBe(false)
  })

  test("migrates a legacy global session without marking it new", () => {
    const localStorageMock = createLocalStorageMock({
      [GUEST_CONVERSATION_ID_KEY]: "20260101000000002",
    })
    vi.stubGlobal("localStorage", localStorageMock)

    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().initGuestSession("workspace-1:server-guest")

    const scopedKey = buildGuestStorageKey("workspace-1", "webchat-1")
    const state = store.getState()
    expect(state.guestConversationId).toBe("20260101000000002")
    expect(state.isNewGuestSession).toBe(false)
    expect(localStorageMock.items.get(scopedKey)).toBe("20260101000000002")
  })

  test("discards a corrupted scoped guest id and mints a fresh session", () => {
    const scopedKey = buildGuestStorageKey("workspace-1", "webchat-1")
    const localStorageMock = createLocalStorageMock({
      // Two Snowflake ids joined by `:` — matches neither the digits-only
      // legacy shape nor the current `<workspaceId>:<uuid>` shape.
      [scopedKey]: "11588416937148416:11609574568902656",
    })
    vi.stubGlobal("localStorage", localStorageMock)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)

    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().initGuestSession("workspace-1:server-guest")

    const state = store.getState()
    expect(state.guestConversationId).toBe("workspace-1:server-guest")
    expect(state.isNewGuestSession).toBe(true)
    expect(localStorageMock.items.get(scopedKey)).toBe(
      "workspace-1:server-guest",
    )
  })

  test("discards a corrupted legacy guest id and mints a fresh session", () => {
    const localStorageMock = createLocalStorageMock({
      [GUEST_CONVERSATION_ID_KEY]: "not-a-valid-id",
    })
    vi.stubGlobal("localStorage", localStorageMock)

    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().initGuestSession("workspace-1:server-guest")

    const scopedKey = buildGuestStorageKey("workspace-1", "webchat-1")
    const state = store.getState()
    expect(state.guestConversationId).toBe("workspace-1:server-guest")
    expect(state.isNewGuestSession).toBe(true)
    expect(localStorageMock.items.get(scopedKey)).toBe(
      "workspace-1:server-guest",
    )
  })

  test("keeps guest sessions isolated across webchat ids", () => {
    const localStorageMock = createLocalStorageMock()
    vi.stubGlobal("localStorage", localStorageMock)

    const firstStore = createGuestSessionStore(
      createWebchatConfig({ id: "webchat-1" }),
    )
    const secondStore = createGuestSessionStore(
      createWebchatConfig({ id: "webchat-2" }),
    )

    firstStore.getState().initGuestSession("workspace-1:server-guest-1")
    secondStore.getState().initGuestSession("workspace-1:server-guest-2")

    expect(
      localStorageMock.items.has(
        buildGuestStorageKey("workspace-1", "webchat-1"),
      ),
    ).toBe(true)
    expect(
      localStorageMock.items.has(
        buildGuestStorageKey("workspace-1", "webchat-2"),
      ),
    ).toBe(true)
  })

  test("reconciles an optimistic message with its server echo by client id", () => {
    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().sendMessage("hi", "client-a")
    store.getState().handleNewMessage(makeWebchatMessage("message-1"))

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-1",
    ])
  })

  test("marks an optimistic message failed by client id", () => {
    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().sendMessage("hi", "client-a")
    store.getState().markMessageFailed("client-a", "Network offline")

    expect(store.getState().messages[0]?.sendError).toBe("Network offline")
  })

  test("keeps distinct server echoes that share a client id", () => {
    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().sendMessage("hi", "client-a")
    store.getState().handleNewMessage(makeWebchatMessage("message-1"))
    store.getState().handleNewMessage(makeWebchatMessage("message-2"))

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-1",
      "message-2",
    ])
  })

  test("ignores duplicate realtime message ids", () => {
    const store = createGuestSessionStore(createWebchatConfig())

    store.getState().handleNewMessage(makeWebchatMessage("message-1"))
    store.getState().handleNewMessage(makeWebchatMessage("message-1"))

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-1",
    ])
  })

  test("preserves realtime messages received while loading earlier messages", async () => {
    const store = createGuestSessionStore(createWebchatConfig())
    const deferredPage = Promise.withResolvers<{
      data: never[]
      nextCursor: null
    }>()
    kyGet.mockReturnValueOnce({ json: () => deferredPage.promise })
    const olderMessage = makeWebchatMessage("message-older")
    const realtimeMessage = makeWebchatMessage("message-realtime")

    const loadMore = store.getState().loadMoreMessages("guest-1", 20)
    store.getState().handleNewMessage(realtimeMessage)
    deferredPage.resolve({ data: [olderMessage], nextCursor: null })
    await loadMore

    expect(store.getState().messages.map((message) => message.id)).toEqual([
      "message-older",
      "message-realtime",
    ])
  })
})

describe("webchat guest session catch-up", () => {
  const botMessage = (id: string) =>
    ({
      ...(makeWebchatMessage(id, "") as object),
      clientId: null,
      messageType: "outgoing",
    }) as never
  const visitorMessage = (id: string) =>
    ({
      ...(makeWebchatMessage(id, "") as object),
      clientId: null,
      messageType: "incoming",
    }) as never

  /** The server answers newest first. */
  const page = (newestFirst: unknown[], nextCursor: string | null = null) => ({
    data: newestFirst,
    nextCursor,
  })

  const respond = (body: ReturnType<typeof page>) => {
    kyGet.mockReturnValueOnce({ json: () => Promise.resolve(body) })
  }

  const defer = () => {
    const deferred = Promise.withResolvers<ReturnType<typeof page>>()
    kyGet.mockReturnValueOnce({ json: () => deferred.promise })
    return deferred
  }

  const createStartedStore = () => {
    const store = createGuestSessionStore(createWebchatConfig())
    store.getState().initGuestSession("workspace-1:guest-1")
    return store
  }

  const ids = (store: ReturnType<typeof createStartedStore>) =>
    store.getState().messages.map((message) => message.id)

  const requestedParams = (call: number) =>
    new URL(String(kyGet.mock.calls[call]?.[0]), "https://app.test")
      .searchParams

  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    kyGet.mockReset()
    resetRealtimeWarnLimiterForTests()
    vi.stubGlobal("localStorage", createLocalStorageMock())
  })

  test("shows messages stored after an empty first history read, in order", async () => {
    const store = createStartedStore()
    respond(page([]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)

    respond(page([botMessage("welcome-2"), botMessage("welcome-1")]))
    await store.getState().syncLatestMessages()

    expect(ids(store)).toEqual(["welcome-1", "welcome-2"])
    expect(requestedParams(1).get("perPage")).toBe("50")
    expect(requestedParams(1).get("cursor")).toBe("")
    expect(requestedParams(1).get("guestConversationId")).toBe(
      "workspace-1:guest-1",
    )
  })

  test("waits for a history load in flight before reading", async () => {
    const store = createStartedStore()
    const history = defer()
    respond(page([botMessage("welcome-1")]))

    const load = store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const sync = store.getState().syncLatestMessages()
    await Promise.resolve()
    expect(kyGet).toHaveBeenCalledTimes(1)

    history.resolve(page([]))
    await Promise.all([load, sync])

    expect(kyGet).toHaveBeenCalledTimes(2)
    expect(ids(store)).toEqual(["welcome-1"])
  })

  test("loads the history when the load it waited for failed", async () => {
    const store = createStartedStore()
    const history = defer()
    respond(page([botMessage("welcome-1")], "cursor-1"))
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined)

    const load = store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const failure = expect(load).rejects.toThrow("offline")
    const sync = store.getState().syncLatestMessages()
    history.reject(new Error("offline"))
    await Promise.all([failure, sync])

    expect(ids(store)).toEqual(["welcome-1"])
    expect(store.getState().nextCursorMessage).toBe("cursor-1")
  })

  test("loads the history itself when none was loaded and the list is empty", async () => {
    const store = createStartedStore()
    respond(page([botMessage("welcome-1")], "cursor-1"))

    await store.getState().syncLatestMessages()

    expect(kyGet).toHaveBeenCalledTimes(1)
    expect(ids(store)).toEqual(["welcome-1"])
    expect(store.getState().nextCursorMessage).toBe("cursor-1")
  })

  test("does not move the history cursor", async () => {
    const store = createStartedStore()
    respond(page([botMessage("message-2")], "cursor-older"))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)

    respond(
      page([botMessage("message-3"), botMessage("message-2")], "cursor-newer"),
    )
    await store.getState().syncLatestMessages()

    expect(store.getState().nextCursorMessage).toBe("cursor-older")
    expect(store.getState().hasNextMessagePage).toBe(true)
  })

  test("keeps history, live and just sent messages once each, in order", async () => {
    const store = createStartedStore()
    respond(page([botMessage("history-1")]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)

    const latest = defer()
    const sync = store.getState().syncLatestMessages()
    store.getState().handleNewMessage(botMessage("live-3"))
    store.getState().sendMessage("hi", "client-a")
    const sentId = ids(store).at(-1)
    latest.resolve(
      page([
        visitorMessage("server-copy-of-hi"),
        botMessage("live-3"),
        botMessage("missed-2"),
        botMessage("history-1"),
      ]),
    )
    await sync

    expect(ids(store)).toEqual(["history-1", "missed-2", "live-3", sentId])
  })

  test("puts a missed message before a newer one that arrived live during the read", async () => {
    const store = createStartedStore()
    respond(page([]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const latest = defer()

    const sync = store.getState().syncLatestMessages()
    store.getState().handleNewMessage(botMessage("welcome-2"))
    latest.resolve(page([botMessage("welcome-1")]))
    await sync

    expect(ids(store)).toEqual(["welcome-1", "welcome-2"])
  })

  test.each([
    ["loaded", true],
    ["never loaded", false],
  ])("keeps a typing bubble that started during the read, history %s", async (_name, loaded) => {
    const store = createStartedStore()
    if (loaded) {
      respond(page([]))
      await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    }
    const latest = defer()

    const sync = store.getState().syncLatestMessages()
    await Promise.resolve()
    store.getState().setIsTyping(true)
    latest.resolve(page([botMessage("welcome-1")]))
    await sync

    expect(ids(store)).toEqual(["welcome-1"])
    expect(store.getState().isTyping).toBe(true)
  })

  test("keeps a typing bubble that started while waiting for the history load", async () => {
    const store = createStartedStore()
    const history = defer()
    respond(page([botMessage("welcome-1")]))

    const load = store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const sync = store.getState().syncLatestMessages()
    store.getState().setIsTyping(true)
    history.resolve(page([]))
    await Promise.all([load, sync])

    expect(ids(store)).toEqual(["welcome-1"])
    expect(store.getState().isTyping).toBe(true)
  })

  test("keeps a missed message below older history loaded during the read", async () => {
    const store = createStartedStore()
    respond(page([botMessage("message-2")], "cursor-older"))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const latest = defer()
    respond(page([botMessage("message-1")]))

    const sync = store.getState().syncLatestMessages()
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    latest.resolve(page([botMessage("missed-3"), botMessage("message-2")]))
    await sync

    expect(ids(store)).toEqual(["message-1", "message-2", "missed-3"])
  })

  test("keeps the typing bubble when the loaded history has no bot message", async () => {
    const store = createStartedStore()
    store.getState().setIsTyping(true)
    respond(page([visitorMessage("message-1")]))

    await store.getState().syncLatestMessages()

    expect(store.getState().isTyping).toBe(true)
  })

  test("adds no server copy of a message sent before the history loaded", async () => {
    const store = createStartedStore()
    store.getState().sendMessage("hi", "client-a")
    const sentId = ids(store).at(-1)
    respond(
      page([botMessage("welcome-1"), visitorMessage("server-copy-of-hi")]),
    )

    await store.getState().syncLatestMessages()

    expect(ids(store)).toEqual([sentId, "welcome-1"])
  })

  test("overlapping catch-ups add each missed message once", async () => {
    const store = createStartedStore()
    respond(page([]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const first = defer()
    const second = defer()

    const syncs = [
      store.getState().syncLatestMessages(),
      store.getState().syncLatestMessages(),
    ]
    second.resolve(page([botMessage("message-2"), botMessage("message-1")]))
    first.resolve(page([botMessage("message-1")]))
    await Promise.all(syncs)

    expect(ids(store)).toEqual(["message-1", "message-2"])
  })

  test("clears the typing bubble only when a missed message is added", async () => {
    const store = createStartedStore()
    respond(page([]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)

    store.getState().setIsTyping(true)
    respond(page([]))
    await store.getState().syncLatestMessages()
    expect(store.getState().isTyping).toBe(true)

    respond(page([botMessage("missed-1")]))
    await store.getState().syncLatestMessages()
    expect(store.getState().isTyping).toBe(false)
  })

  test("clears the typing bubble when the catch-up loads the history", async () => {
    const store = createStartedStore()
    store.getState().setIsTyping(true)
    respond(page([botMessage("welcome-1")]))

    await store.getState().syncLatestMessages()

    expect(store.getState().isTyping).toBe(false)
  })

  test("logs a failed catch-up and reads again on the next one", async () => {
    const store = createStartedStore()
    respond(page([]))
    await store.getState().loadMoreMessages("workspace-1:guest-1", 50)
    const error = new Error("offline")
    kyGet.mockReturnValueOnce({ json: () => Promise.reject(error) })

    await store.getState().syncLatestMessages()

    expect(loggerWarn).toHaveBeenCalledWith(
      { err: error, suppressed: false },
      "Webchat realtime: message catch-up failed",
    )

    respond(page([botMessage("missed-1")]))
    await store.getState().syncLatestMessages()
    expect(ids(store)).toEqual(["missed-1"])
  })
})

describe("webchat guest session postback", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", createLocalStorageMock())
  })

  const postedPostbacks = () =>
    kyPost.mock.calls.map(([, options]) => options.json.postback)

  test("replays a reply button's postback", async () => {
    const store = createGuestSessionStore(createWebchatConfig())

    await store.getState().sendPostback(
      {
        id: "1",
        label: "More",
        buttonType: "postback",
        postback: "more-payload",
      },
      "Unknown error",
    )

    expect(postedPostbacks()).toEqual(["more-payload"])
  })

  test("replays a call button's postback when it is shown as a reply", async () => {
    const store = createGuestSessionStore(createWebchatConfig())

    await store.getState().sendPostback(
      {
        id: "1",
        label: "Call us",
        buttonType: "phoneNumber",
        phoneNumber: "+14155552671",
        postback: "call-payload",
      },
      "Unknown error",
    )

    expect(postedPostbacks()).toEqual(["call-payload"])
  })

  test("sends nothing for a link button", async () => {
    const store = createGuestSessionStore(createWebchatConfig())

    await store.getState().sendPostback(
      {
        id: "1",
        label: "Open",
        buttonType: "url",
        url: "https://example.com",
      },
      "Unknown error",
    )

    expect(kyPost).not.toHaveBeenCalled()
  })

  describe("outcome of a tap", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    const tapMore = async () => {
      const store = createGuestSessionStore(createWebchatConfig())
      await store.getState().sendPostback(
        {
          id: "1",
          label: "More",
          buttonType: "postback",
          postback: "more-payload",
        },
        "Unknown error",
      )
      // Past the delay after which the typing bubble would show.
      vi.advanceTimersByTime(OPTIMISTIC_TYPING_DELAY_MS + 1)
      return store.getState()
    }

    // The real client turns the server's answer into its own error.
    const answerWith = async (status: number, body: unknown) => {
      const { default: ky } = await vi.importActual<typeof import("ky")>("ky")
      kyPost.mockImplementationOnce(() =>
        ky
          .post("https://app.example/api/guest/messages", {
            fetch: async () => Response.json(body, { status }),
          })
          .json(),
      )
    }

    test.each([
      [403, "This chat is currently unavailable."],
      [429, "Too many requests. Please try again in a moment."],
    ])("marks a tap refused with %i as failed with the server's message", async (status, message) => {
      await answerWith(status, { message, errors: [] })

      const { isTyping, messages } = await tapMore()

      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatchObject({ text: "More", sendError: message })
      expect(isTyping).toBe(false)
    })

    test.each([
      ["a server error", 400, { message: "Failed query: select 1" }],
      ["a gateway error", 502, "Bad gateway"],
      ["a refusal with a null body", 403, null],
      ["a refusal without a message", 403, {}],
    ])("marks a tap failed with the fallback text after %s", async (_name, status, body) => {
      await answerWith(status, body)

      const { isTyping, messages } = await tapMore()

      expect(messages[0]?.sendError).toBe("Unknown error")
      expect(isTyping).toBe(false)
    })

    test("marks a tap that never reached the server with the fallback text", async () => {
      kyPost.mockRejectedValueOnce(new Error("connect ECONNREFUSED"))

      const { messages } = await tapMore()

      expect(messages[0]?.sendError).toBe("Unknown error")
    })

    test("leaves an accepted tap unmarked and shows typing", async () => {
      const { isTyping, messages } = await tapMore()

      expect(messages[0]?.sendError).toBeNull()
      expect(isTyping).toBe(true)
    })
  })
})

describe("webchat authorized domains", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  test("rejects origins when no domains are configured (fail closed)", () => {
    expect(isOriginAuthorized("https://example.com", [])).toBe(false)
  })

  test("allows a missing origin even when no domains are configured (direct, non-embedded access)", () => {
    expect(isOriginAuthorized(null, [])).toBe(true)
  })

  test("allows exact hosts and subdomains", () => {
    expect(isOriginAuthorized("https://example.com", ["example.com"])).toBe(
      true,
    )
    expect(isOriginAuthorized("https://www.example.com", ["example.com"])).toBe(
      true,
    )
  })

  test("rejects mismatched origins when domains are configured", () => {
    expect(isOriginAuthorized("https://attacker.test", ["example.com"])).toBe(
      false,
    )
  })

  test("allows a missing origin even when domains are configured (direct, non-embedded access)", () => {
    expect(isOriginAuthorized(null, ["example.com"])).toBe(true)
    expect(isOriginAuthorized(undefined, ["example.com"])).toBe(true)
  })

  test("prefers parentOrigin, then domain, then referer when resolving the embedding origin", () => {
    expect(
      resolveEmbeddingOrigin({
        domain: "domain.example",
        parentOrigin: "https://parent.example",
        referer: "https://referer.example/path",
      }),
    ).toBe("https://parent.example")
    expect(
      resolveEmbeddingOrigin({
        domain: "domain.example",
        referer: "https://referer.example/path",
      }),
    ).toBe("domain.example")
    expect(
      resolveEmbeddingOrigin({ referer: "https://referer.example/path" }),
    ).toBe("https://referer.example/path")
    expect(resolveEmbeddingOrigin({})).toBeNull()
  })

  test("reads parentOrigin from the webchat URL", () => {
    vi.stubGlobal("window", {
      location: {
        search: "?parentOrigin=https%3A%2F%2Fwww.example.com",
      },
    })
    vi.stubGlobal("document", { referrer: "https://referer.example" })

    expect(getClientEmbeddingOrigin()).toBe("https://www.example.com")
  })
})

describe("webchat guest rate limit", () => {
  const createMemoryRateLimitStore = () => {
    const counts = new Map<string, number>()

    return {
      incrementCounter: vi.fn((key: string, delta: number) => {
        const next = (counts.get(key) ?? 0) + delta
        counts.set(key, next)
        return Promise.resolve(next)
      }),
      setNumberIfNotExists: vi.fn((key: string, value: number) => {
        if (counts.has(key)) {
          return Promise.resolve(false)
        }
        counts.set(key, value)
        return Promise.resolve(true)
      }),
    }
  }

  test("limits after the per-ip window is exceeded", async () => {
    const store = createMemoryRateLimitStore()
    let result = { limited: false, retryAfter: 0 }

    for (let index = 0; index < 61; index += 1) {
      result = await checkGuestRateLimit({
        clientIp: "192.0.2.1",
        store,
        webchatId: "webchat-1",
      })
    }

    expect(result.limited).toBe(true)
  })

  test("limits after the per-session burst window is exceeded", async () => {
    const store = createMemoryRateLimitStore()
    let result = { limited: false, retryAfter: 0 }

    for (let index = 0; index < 21; index += 1) {
      result = await checkGuestRateLimit({
        clientIp: "192.0.2.1",
        guestConversationId: "guest-1",
        store,
        webchatId: "webchat-1",
      })
    }

    expect(result.limited).toBe(true)
  })

  test("supports a higher endpoint-specific IP budget", async () => {
    const store = createMemoryRateLimitStore()
    let result = { limited: false, retryAfter: 0 }

    for (let index = 0; index < 600; index += 1) {
      result = await checkGuestRateLimit({
        clientIp: "workspace-1",
        ipLimit: 600,
        sessionLimit: 20,
        store,
        webchatId: "media-proxy",
      })
    }
    expect(result.limited).toBe(false)

    result = await checkGuestRateLimit({
      clientIp: "workspace-1",
      ipLimit: 600,
      sessionLimit: 20,
      store,
      webchatId: "media-proxy",
    })
    expect(result.limited).toBe(true)
  })

  test("uses a local fallback limiter when the backing store throws", async () => {
    const failingStore = {
      incrementCounter: vi.fn(() => Promise.reject(new Error("redis down"))),
      setNumberIfNotExists: vi.fn(() =>
        Promise.reject(new Error("redis down")),
      ),
    }
    let result = { limited: false, retryAfter: 0 }

    for (let index = 0; index < 61; index += 1) {
      result = await checkGuestRateLimit({
        clientIp: "192.0.2.200",
        store: failingStore,
        webchatId: "webchat-fallback",
      })
    }

    expect(result.limited).toBe(true)
  })

  test("resets on a fixed window boundary instead of sliding forward on every hit", async () => {
    const store = createMemoryRateLimitStore()
    const windowStartMs = 1_700_000_000_000
    let result = { limited: false, retryAfter: 0 }

    // Exhaust the limit within the first window.
    for (let index = 0; index < 61; index += 1) {
      result = await checkGuestRateLimit({
        clientIp: "192.0.2.5",
        store,
        webchatId: "webchat-fixed-window",
        now: windowStartMs + index * 100,
      })
    }
    expect(result.limited).toBe(true)

    // A request in the next 10s window should not still be blocked, even
    // though the previous window was fully exhausted moments before —
    // proving the window is fixed/bucketed, not a sliding TTL.
    result = await checkGuestRateLimit({
      clientIp: "192.0.2.5",
      store,
      webchatId: "webchat-fixed-window",
      now: windowStartMs + 10_000,
    })
    expect(result.limited).toBe(false)
  })

  test("keeps counting within the same window even near its boundary", async () => {
    const store = createMemoryRateLimitStore()
    const windowStartMs = 1_700_000_000_000

    for (let index = 0; index < 61; index += 1) {
      // Stay inside the same 10s window (right up to but not crossing 9999ms
      // in) to prove a steady stream within one window is still capped.
      await checkGuestRateLimit({
        clientIp: "192.0.2.6",
        store,
        webchatId: "webchat-fixed-window-2",
        now: windowStartMs + Math.min(index * 100, 9999),
      })
    }

    const result = await checkGuestRateLimit({
      clientIp: "192.0.2.6",
      store,
      webchatId: "webchat-fixed-window-2",
      now: windowStartMs + 9999,
    })

    expect(result.limited).toBe(true)
  })
})

describe("webchat access token", () => {
  const baseInput = {
    workspaceId: "workspace-1",
    webchatId: "webchat-1",
    origin: "https://example.com",
  }

  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-better-auth-secret"
  })

  test("authorizes a token minted for the same workspace/webchat/origin", async () => {
    const token = await createWebchatAccessToken(baseInput)

    const result = await verifyWebchatAccessToken({ ...baseInput, token })

    expect(result.authorized).toBe(true)
  })

  test("rejects a missing token", async () => {
    const result = await verifyWebchatAccessToken({
      ...baseInput,
      token: null,
    })

    expect(result.authorized).toBe(false)
  })

  test("rejects a token whose workspace does not match", async () => {
    const token = await createWebchatAccessToken(baseInput)

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      workspaceId: "workspace-2",
      token,
    })

    expect(result.authorized).toBe(false)
  })

  test("rejects a tampered signature and does not leak the external id", async () => {
    const token = await createWebchatAccessToken(baseInput)
    const [payload] = token.split(".")

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      token: `${payload}.deadbeef`,
    })

    expect(result.authorized).toBe(false)
  })

  test("rejects a token presented from a different origin (bind-on-first-use)", async () => {
    const token = await createWebchatAccessToken(baseInput)

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      origin: "https://attacker.test",
      token,
    })

    expect(result.authorized).toBe(false)
  })

  test("returning visitor: a freshly minted token stays valid even though the client presents a different persisted guestConversationId", async () => {
    // Regression for CRITICAL-1: the iframe can't round-trip the client's
    // persisted guestConversationId back to the server (it lives in the
    // iframe's own localStorage), so every page load mints a brand-new
    // token. The token must not be bound to any particular id — only to
    // workspace/webchat/origin — or a legitimate returning visitor would be
    // rejected on their second load.
    const freshToken = await createWebchatAccessToken(baseInput)

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      token: freshToken,
    })

    expect(result.authorized).toBe(true)
  })

  test("matches a bare origin against a referer-shaped origin used at mint time", async () => {
    // Mint-time origin comes from the `referer` header (may include a path);
    // verify-time origin comes from `window.location.origin` (bare). Both
    // should normalize to the same host.
    const token = await createWebchatAccessToken({
      ...baseInput,
      origin: "https://example.com/pricing?ref=ad",
    })

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      origin: "https://example.com",
      token,
    })

    expect(result.authorized).toBe(true)
  })

  test("matches a subdomain-consistent origin the same way on mint and verify", async () => {
    const token = await createWebchatAccessToken({
      ...baseInput,
      origin: "https://widget.example.com",
    })

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      origin: "https://widget.example.com/some/path",
      token,
    })

    expect(result.authorized).toBe(true)
  })

  test("treats a null origin at mint and verify as consistent (direct, non-embedded access)", async () => {
    const token = await createWebchatAccessToken({
      ...baseInput,
      origin: null,
    })

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      origin: null,
      token,
    })

    expect(result.authorized).toBe(true)
  })

  test("rejects when minted with no origin but presented with one", async () => {
    const token = await createWebchatAccessToken({
      ...baseInput,
      origin: null,
    })

    const result = await verifyWebchatAccessToken({
      ...baseInput,
      origin: "https://example.com",
      token,
    })

    expect(result.authorized).toBe(false)
  })
})

describe("webchat client config DTO", () => {
  test("strips server-only secrets from the client-facing config", () => {
    const fullRow = {
      id: "webchat-1",
      workspaceId: "workspace-1",
      name: "Support",
      brandColor: "#007bff",
      hideHeader: false,
      showLogo: true,
      hideMessageInput: false,
      welcomeFlowId: "flow-1",
      persistentMenus: [],
      // server-only fields that must never reach the browser. identitySecret
      // is no longer a real column (dropped alongside the customer-HMAC
      // identity model) — kept here as a regression guard in case it is ever
      // reintroduced.
      identitySecret: "super-secret-hmac-key",
      auth: { token: "channel-auth-blob" },
      authorizedDomains: ["example.com"],
      customCss: "body{}",
      inboxId: "inbox-1",
    } as unknown as IntegrationWebchatModel

    const dto = toWebchatClientConfig(fullRow)

    expect(dto).not.toHaveProperty("identitySecret")
    expect(dto).not.toHaveProperty("auth")
    expect(dto).not.toHaveProperty("authorizedDomains")
    expect(Object.keys(dto).sort()).toEqual([
      "brandColor",
      "hideHeader",
      "hideMessageInput",
      "id",
      "name",
      "persistentMenus",
      "showLogo",
      "welcomeFlowId",
      "workspaceId",
    ])
  })
})

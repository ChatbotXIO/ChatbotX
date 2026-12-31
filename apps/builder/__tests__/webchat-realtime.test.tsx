import { RealtimeFatalError } from "@chatbotx.io/realtime-protocol"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, test, vi } from "vitest"
import {
  reloadGuestSessionAfterFatalRealtimeError,
  WebchatRealtime,
} from "@/features/integration-webchat/webchat-realtime"

const {
  capturedSocketOptions,
  guestStore,
  loggerWarn,
  setIsTyping,
  syncLatestMessages,
} = vi.hoisted(() => ({
  guestStore: { parentOrigin: null as string | null },
  capturedSocketOptions: {
    current: null as null | {
      getUrl: () => Promise<string>
      onError: (error: unknown) => void
      onMessage: (data: string) => void
      onOpen: () => void
      onResync: () => void
    },
  },
  loggerWarn: vi.fn(),
  setIsTyping: vi.fn(),
  syncLatestMessages: vi.fn(),
}))

vi.mock("@/features/tenant", () => ({
  useTenantSettings: () => ({ publicRealtimeUrl: "wss://app.test/ws/" }),
}))
vi.mock("@/lib/log", () => ({ logger: { warn: loggerWarn } }))
vi.mock(
  "@/features/integration-webchat/providers/store/guest-session-provider",
  () => ({
    useGuestSessionStore: (selector: (state: unknown) => unknown) =>
      selector({
        handleNewMessage: vi.fn(),
        parentOrigin: guestStore.parentOrigin,
        setIsTyping,
        syncLatestMessages,
      }),
  }),
)
vi.mock("@/features/realtime/use-realtime-socket", () => ({
  useRealtimeSocket: (options: {
    getUrl: () => Promise<string>
    onError: (error: unknown) => void
    onMessage: (data: string) => void
    onOpen: () => void
    onResync: () => void
  }) => {
    capturedSocketOptions.current = options
  },
}))

afterEach(() => {
  capturedSocketOptions.current = null
  loggerWarn.mockClear()
  setIsTyping.mockClear()
  syncLatestMessages.mockClear()
  guestStore.parentOrigin = null
  window.history.replaceState(null, "", "/")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("reloads the guest session after an expired access token fails a reconnect", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 403 })),
  )

  const container = document.createElement("div")
  const root: Root = createRoot(container)
  act(() => {
    root.render(
      <WebchatRealtime
        accessToken="access-token-1"
        guestConversationId="workspace-1:guest-1"
        webchatId="webchat-1"
        workspaceId="workspace-1"
      />,
    )
  })

  const options = capturedSocketOptions.current
  expect(options).not.toBeNull()
  if (!options) {
    throw new Error("Realtime socket options were not captured")
  }

  await expect(options.getUrl()).rejects.toBeInstanceOf(RealtimeFatalError)

  const reload = vi.fn()
  expect(
    reloadGuestSessionAfterFatalRealtimeError({
      error: new RealtimeFatalError("expired"),
      hasOpened: false,
      reload,
    }),
  ).toBe(false)
  expect(
    reloadGuestSessionAfterFatalRealtimeError({
      error: new RealtimeFatalError("expired"),
      hasOpened: true,
      reload,
    }),
  ).toBe(true)
  expect(reload).toHaveBeenCalledOnce()

  act(() => {
    options.onError(new RealtimeFatalError("realtime access revoked"))
  })
  expect(loggerWarn).toHaveBeenCalledWith(
    { err: expect.any(RealtimeFatalError), suppressed: false },
    "Webchat realtime: socket connection failed",
  )

  act(() => {
    root.unmount()
  })
})

test("keeps guest conversation ids unescaped in the proxied realtime route", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ token: "realtime-token" })),
  )

  const container = document.createElement("div")
  const root: Root = createRoot(container)
  act(() => {
    root.render(
      <WebchatRealtime
        accessToken="access-token-1"
        guestConversationId="workspace-1:guest-1"
        webchatId="webchat-1"
        workspaceId="workspace-1"
      />,
    )
  })

  const options = capturedSocketOptions.current
  expect(options).not.toBeNull()
  if (!options) {
    throw new Error("Realtime socket options were not captured")
  }

  const socketUrl = new URL(await options.getUrl())
  expect(socketUrl.pathname).toBe("/ws/rt/guests/workspace-1:guest-1")
  expect(socketUrl.searchParams.get("token")).toBe("realtime-token")

  act(() => {
    root.unmount()
  })
})

test("mints a realtime token with the origin the server signed, also after it changes", async () => {
  const fetchMock = vi.fn(async (_url: string, _init: { body: string }) =>
    Response.json({ token: "realtime-token" }),
  )
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(document, "referrer", "get").mockReturnValue(
    "https://referrer.example/",
  )
  window.history.replaceState(
    null,
    "",
    "/webchat?parentOrigin=https%3A%2F%2Furl.example",
  )

  const container = document.createElement("div")
  const root: Root = createRoot(container)
  const mintedOrigin = async (signed: string | null) => {
    guestStore.parentOrigin = signed
    act(() => {
      root.render(
        <WebchatRealtime
          accessToken="access-token-1"
          guestConversationId="workspace-1:guest-1"
          webchatId="webchat-1"
          workspaceId="workspace-1"
        />,
      )
    })
    await capturedSocketOptions.current?.getUrl()
    const body = fetchMock.mock.lastCall?.[1].body
    if (!body) {
      throw new Error("Realtime token request body was not captured")
    }
    return JSON.parse(body).parentOrigin
  }

  expect(await mintedOrigin("https://app.example/space/1")).toBe(
    "https://app.example/space/1",
  )
  expect(await mintedOrigin(null)).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledTimes(2)

  act(() => {
    root.unmount()
  })
})

test.each([
  { data: { typing: true, seconds: 3 }, expected: [true, 3] },
  { data: { typing: true }, expected: [true, undefined] },
])("forwards typing event $data to the store", ({ data, expected }) => {
  const container = document.createElement("div")
  const root: Root = createRoot(container)
  act(() => {
    root.render(
      <WebchatRealtime
        accessToken="access-token-1"
        guestConversationId="workspace-1:guest-1"
        webchatId="webchat-1"
        workspaceId="workspace-1"
      />,
    )
  })

  const options = capturedSocketOptions.current
  if (!options) {
    throw new Error("Realtime socket options were not captured")
  }

  act(() => {
    options.onMessage(
      JSON.stringify({
        batch: [{ eventType: "typing", data }],
        seq: "1-0",
      }),
    )
  })

  expect(setIsTyping).toHaveBeenCalledWith(...expected)

  act(() => {
    root.unmount()
  })
})

test("an outgoing message clears timed typing and nothing turns it back on", () => {
  vi.useFakeTimers()
  const container = document.createElement("div")
  const root: Root = createRoot(container)
  act(() => {
    root.render(
      <WebchatRealtime
        accessToken="access-token-1"
        guestConversationId="workspace-1:guest-1"
        webchatId="webchat-1"
        workspaceId="workspace-1"
      />,
    )
  })

  const options = capturedSocketOptions.current
  if (!options) {
    throw new Error("Realtime socket options were not captured")
  }

  act(() => {
    options.onMessage(
      JSON.stringify({
        batch: [
          { eventType: "typing", data: { typing: true, seconds: 30 } },
          {
            eventType: "messageCreated",
            data: { id: "message-1", messageType: "outgoing" },
          },
        ],
        seq: "1-0",
      }),
    )
  })

  expect(setIsTyping.mock.calls).toEqual([[true, 30], [false]])

  act(() => {
    vi.advanceTimersByTime(31_000)
  })
  expect(setIsTyping).toHaveBeenCalledTimes(2)

  act(() => {
    root.unmount()
  })
  vi.useRealTimers()
})

test("catches up on missed messages each time the socket opens", () => {
  const container = document.createElement("div")
  const root: Root = createRoot(container)
  act(() => {
    root.render(
      <WebchatRealtime
        accessToken="access-token-1"
        guestConversationId="workspace-1:guest-1"
        webchatId="webchat-1"
        workspaceId="workspace-1"
      />,
    )
  })

  const options = capturedSocketOptions.current
  if (!options) {
    throw new Error("Realtime socket options were not captured")
  }
  expect(syncLatestMessages).not.toHaveBeenCalled()

  act(() => {
    options.onOpen()
  })
  expect(syncLatestMessages).toHaveBeenCalledTimes(1)

  act(() => {
    options.onOpen()
  })
  expect(syncLatestMessages).toHaveBeenCalledTimes(2)

  act(() => {
    root.unmount()
  })
})

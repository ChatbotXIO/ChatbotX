import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  action: vi.fn(),
  searchParams: new URLSearchParams(),
  toastError: vi.fn(),
}))

vi.mock("@/features/messages/actions/create-webchat-message.action", () => ({
  createWebchatMessageAction: mocks.action,
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => mocks.searchParams,
}))
vi.mock("@/features/integration-webchat/browser-profile-fields", () => ({
  getWebchatProfileFields: () => ({}),
}))
// The wrapper's other children make their own calls; only the start call is
// under test here.
vi.mock("@/features/integration-webchat/webchat-header", () => ({
  WebchatHeader: () => null,
}))
vi.mock("@/features/integration-webchat/webchat-message-input", () => ({
  WebchatMessageInput: () => null,
}))
vi.mock("@/features/integration-webchat/webchat-message-list", () => ({
  WebchatMessageList: () => null,
}))
vi.mock("@/features/integration-webchat/webchat-realtime", () => ({
  WebchatRealtime: () => null,
}))

const { default: WebchatRef } = await import(
  "@/features/integration-webchat/components/webchat-ref"
)
const { GuestSessionStoreProvider } = await import(
  "@/features/integration-webchat/providers/store/guest-session-provider"
)
const { WebchatWrapper } = await import(
  "@/features/integration-webchat/webchat-wrapper"
)

describe("WebchatRef", () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const openChat = () =>
    act(() =>
      root.render(
        <WebchatRef
          guestConversationId="guest-1"
          parentOrigin={null}
          webchatId="2"
          workspaceId="1"
        />,
      ),
    )

  test("shows the server's message when the session start is refused", async () => {
    mocks.action.mockResolvedValue({
      serverError: "This chat is currently unavailable.",
    })

    openChat()

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        "This chat is currently unavailable.",
      ),
    )
    expect(mocks.action).toHaveBeenCalledOnce()
  })

  test("shows the generic message when the failure carries none", async () => {
    mocks.action.mockResolvedValue({
      validationErrors: { _errors: ["Invalid"] },
    })

    openChat()

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        "messages.unknownError",
      ),
    )
  })

  test.each([
    {
      signed: "https://app.example/space/1",
      sent: "https://app.example/space/1",
    },
    { signed: null, sent: undefined },
  ])("starts the session with the origin the server signed: $signed", async ({
    signed,
    sent,
  }) => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://referrer.example/",
    )
    mocks.action.mockResolvedValue({ data: null })

    act(() =>
      root.render(
        <GuestSessionStoreProvider
          accessToken="access-token"
          config={{ id: "2", workspaceId: "1", brandColor: "#000000" } as never}
          parentOrigin={signed}
          serverGuestConversationId="1:guest-1"
          workspaceLogoUrl="https://storage.example/logo.png"
        >
          <WebchatWrapper />
        </GuestSessionStoreProvider>,
      ),
    )

    await vi.waitFor(() => expect(mocks.action).toHaveBeenCalledOnce())
    const input = mocks.action.mock.calls[0]?.[0]
    expect(input).toMatchObject({ accessToken: "access-token", init: true })
    expect(input.parentOrigin).toBe(sent)
  })

  test("shows no error when the session starts", async () => {
    mocks.action.mockResolvedValue({ data: null })

    openChat()
    await vi.waitFor(() => expect(mocks.action).toHaveBeenCalledOnce())
    await act(async () => {
      await Promise.resolve()
    })

    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})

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

const { default: WebchatRef } = await import(
  "@/features/integration-webchat/components/webchat-ref"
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
  })

  const openChat = () =>
    act(() =>
      root.render(
        <WebchatRef
          guestConversationId="guest-1"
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

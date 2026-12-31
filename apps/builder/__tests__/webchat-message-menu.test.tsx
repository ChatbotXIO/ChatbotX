import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  action: vi.fn(),
  parentOrigin: null as string | null,
  getMenus: () => [{ label: "Sales", type: "flow", flowId: "1" }],
  toastError: vi.fn(),
}))

vi.mock("@/features/messages/actions/create-webchat-message.action", () => ({
  createWebchatMessageAction: mocks.action,
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/features/integration-webchat/browser-profile-fields", () => ({
  getWebchatProfileFields: () => ({}),
}))
vi.mock(
  "@/features/integration-webchat/providers/store/guest-session-provider",
  () => ({
    useGuestSessionStore: (selector: (state: unknown) => unknown) =>
      selector({
        appendMessage: vi.fn(),
        getMenus: mocks.getMenus,
        guestConversationId: "guest-1",
        parentOrigin: mocks.parentOrigin,
      }),
  }),
)
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => children,
  DropdownMenuItem: (props: { children: ReactNode; onClick: () => void }) => (
    <button onClick={props.onClick} type="button">
      {props.children}
    </button>
  ),
  DropdownMenuTrigger: () => null,
}))

const { default: WebchatMessageMenu } = await import(
  "@/features/integration-webchat/components/webchat-message-menu"
)

describe("WebchatMessageMenu", () => {
  let root: Root
  let container: HTMLDivElement

  const renderMenu = () =>
    act(() => root.render(<WebchatMessageMenu webchatId="2" workspaceId="1" />))

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.parentOrigin = null
    renderMenu()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const pickMenuItem = () =>
    act(() => container.querySelector("button")?.click())

  test("shows the server's message when a menu item is refused", async () => {
    mocks.action.mockResolvedValue({
      serverError: "This chat is currently unavailable.",
    })

    pickMenuItem()

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        "This chat is currently unavailable.",
      ),
    )
  })

  test("shows the generic message when the failure carries none", async () => {
    mocks.action.mockResolvedValue({
      validationErrors: { _errors: ["Invalid"] },
    })

    pickMenuItem()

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
  ])("sends the origin the server signed: $signed", async ({
    signed,
    sent,
  }) => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://referrer.example/",
    )
    mocks.action.mockResolvedValue({ data: null })
    mocks.parentOrigin = signed
    renderMenu()

    pickMenuItem()

    await vi.waitFor(() => expect(mocks.action).toHaveBeenCalledOnce())
    expect(mocks.action.mock.calls[0]?.[0].parentOrigin).toBe(sent)
  })

  test("shows no error when a menu item is accepted", async () => {
    mocks.action.mockResolvedValue({ data: null })

    pickMenuItem()
    await vi.waitFor(() => expect(mocks.action).toHaveBeenCalledOnce())
    await act(async () => {
      await Promise.resolve()
    })

    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})

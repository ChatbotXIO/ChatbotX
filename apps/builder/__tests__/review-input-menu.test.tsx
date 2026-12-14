import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/features/flows/components/select-flow-dialog", () => ({
  SelectFlowDialog: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="flow">{children}</div>
  ),
}))
vi.mock("@/features/saved-replies/saved-reply-manage", () => ({
  default: () => <div data-testid="saved-replies" />,
}))
vi.mock("@/features/messages/components/create-appointment-trigger", () => ({
  CreateAppointmentDialogTrigger: () => <div data-testid="appointment" />,
}))
vi.mock("@/features/messages/components/emoji-picker", () => ({
  default: () => <div data-testid="emoji" />,
}))
vi.mock("@/features/messages/components/send-channel-post-trigger", () => ({
  SendChannelPostDialogTrigger: () => <div data-testid="channel-post" />,
}))
vi.mock("@/features/messages/components/send-products-trigger", () => ({
  SendProductsDialogTrigger: () => <div data-testid="products" />,
}))

const { InputMenu } = await import("@/features/messages/components/input-menu")

describe("InputMenu on each kind of thread", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (sourceId: string | null) =>
    act(() =>
      root.render(
        <InputMenu
          contactInbox={{ channel: "messenger", inboxId: "inbox-1" }}
          manualCapiSignal={<div data-testid="capi-signal" />}
          onSelectSavedReply={vi.fn()}
          setContent={vi.fn()}
          sourceId={sourceId}
        />,
      ),
    )

  const present = () =>
    [
      "flow",
      "capi-signal",
      "products",
      "channel-post",
      "appointment",
      "emoji",
      "saved-replies",
    ].filter((id) => container.querySelector(`[data-testid="${id}"]`) !== null)

  test("a review thread sends no flow, product, post or booking link and offers no saved replies", () => {
    render("review:review-1")
    expect(present()).toEqual(["emoji"])
  })

  test("a comment thread keeps its saved replies", () => {
    render("post-9")
    expect(present()).toEqual(["emoji", "saved-replies"])
  })

  test("a direct chat keeps every tool its channel offers", () => {
    render(null)
    expect(present()).toContain("flow")
    expect(present()).toContain("saved-replies")
  })
})

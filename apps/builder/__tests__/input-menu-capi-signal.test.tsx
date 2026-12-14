import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/features/flows/components/select-flow-dialog", () => ({
  SelectFlowDialog: () => null,
}))
vi.mock("@/features/saved-replies/saved-reply-manage", () => ({
  default: () => null,
}))
vi.mock("@/features/messages/components/create-appointment-trigger", () => ({
  CreateAppointmentDialogTrigger: () => null,
}))
vi.mock("@/features/messages/components/emoji-picker", () => ({
  default: () => null,
}))
vi.mock("@/features/messages/components/send-channel-post-trigger", () => ({
  SendChannelPostDialogTrigger: () => null,
}))
vi.mock("@/features/messages/components/send-products-trigger", () => ({
  SendProductsDialogTrigger: () => null,
}))

const { InputMenu } = await import("@/features/messages/components/input-menu")

describe("InputMenu CAPI signal button", () => {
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

  const render = (sourceId: string | null = null) =>
    act(() =>
      root.render(
        <InputMenu
          manualCapiSignal={<div data-testid="capi-signal">conv-1</div>}
          onSelectSavedReply={vi.fn()}
          setContent={vi.fn()}
          sourceId={sourceId}
        />,
      ),
    )

  test("renders next to the other composer tools", () => {
    render()

    expect(
      container.querySelector('[data-testid="capi-signal"]')?.textContent,
    ).toBe("conv-1")
  })

  test("is hidden on a comment thread", () => {
    render("post-1")

    expect(container.querySelector('[data-testid="capi-signal"]')).toBeNull()
  })
})

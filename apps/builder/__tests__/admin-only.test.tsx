// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isExecuting: false }),
}))
vi.mock(
  "@/features/integration-messenger/actions/update-handover-resume-flow.action",
  () => ({ updateHandoverResumeFlowAction: { bind: () => "bound-action" } }),
)
vi.mock("@/features/sequences/components/flow-selector", () => ({
  FlowSelectorSimple: () => <span data-testid="flow-selector" />,
}))
vi.mock("@chatbotx.io/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="tooltip">{children}</div>
  ),
  TooltipTrigger: ({ render }: { render: React.ReactNode }) => render,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="tooltip-content">{children}</span>
  ),
}))

const { AdminOnly } = await import("@/components/admin-only")
const { ConversationRoutingCard: MessengerRoutingCard } = await import(
  "@/features/integration-messenger/components/conversation-routing-card"
)

describe("AdminOnly", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderCard = (isSuperAdmin: boolean) =>
    act(() =>
      root.render(
        <MessengerRoutingCard
          handoverResumeFlowId="flow-1"
          integrationMessengerId="ms-1"
          isSuperAdmin={isSuperAdmin}
          workspaceId="ws-1"
        />,
      ),
    )

  test("renders the child untouched when enabled", () => {
    act(() =>
      root.render(
        <AdminOnly isDisabled={false} tooltip="admins only">
          <button type="button">save</button>
        </AdminOnly>,
      ),
    )
    expect(container.querySelector('[data-testid="tooltip"]')).toBeNull()
    expect(container.querySelector("button")?.textContent).toBe("save")
  })

  test("wraps the child in a full-width span with the tooltip when disabled", () => {
    act(() =>
      root.render(
        <AdminOnly isDisabled tooltip="admins only">
          <button disabled type="button">
            save
          </button>
        </AdminOnly>,
      ),
    )
    expect(container.querySelector("span.inline-flex.w-full button")).not.toBe(
      null,
    )
    expect(
      container.querySelector('[data-testid="tooltip-content"]')?.textContent,
    ).toBe("admins only")
  })

  test("messenger routing card explains the disabled picker to a non super admin", () => {
    renderCard(false)
    expect(container.querySelector("fieldset")?.disabled).toBe(true)
    expect(
      container.querySelector('[data-testid="tooltip-content"]')?.textContent,
    ).toBe("conversationRouting.settings.adminOnly")
  })

  test("messenger routing card gives a super admin no disabled wrapper", () => {
    renderCard(true)
    expect(container.querySelector("fieldset")?.disabled).toBe(false)
    expect(container.querySelector('[data-testid="tooltip"]')).toBeNull()
  })
})

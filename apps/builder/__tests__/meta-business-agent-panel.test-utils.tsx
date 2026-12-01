import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, vi } from "vitest"
import { resetState, state } from "./meta-business-agent-panel.mocks"

// Fixtures and the render harness shared by the `meta-business-agent-*.test.tsx`
// suites. The importing spec registers the `vi.mock(...)` calls first.

const { MetaBusinessAgentPanel } = await import(
  "@/features/meta-business-agent/components/meta-business-agent-panel"
)

export const setValue = (
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) => {
  const prototype =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
}

export const PHONE_NUMBER = "+1 555 010 0000"
export const LINKS = {
  whatsappManager: "https://manager.example",
  routing: "https://routing.example",
  billing: "https://billing.example",
}
export const IDS = { workspaceId: "ws-1", inboxId: "inbox-1" }
export const CHECKLIST = {
  businessInfo: { filledFields: 3 },
  faqs: { count: 2 },
  instructions: { active: 1, inReview: 1, blocked: 0 },
  storeConnection: { status: "notConnected" },
}
export const overview = (status: string, withChecklist = true) => ({
  status,
  unavailableReason: null,
  checklist: withChecklist ? CHECKLIST : null,
  checkedAt: new Date(),
})

/**
 * Renders the panel into one container for the whole file and resets the mock
 * state around every test. Call it once, in a `describe` body.
 */
export const panelHarness = () => {
  const container = document.createElement("div")
  let root: Root

  const render = (canManage = true, phoneNumber = PHONE_NUMBER) =>
    act(() => {
      root.render(
        <MetaBusinessAgentPanel
          canManage={canManage}
          inboxId="inbox-1"
          integrationWhatsappId="wa-1"
          links={LINKS}
          phoneNumber={phoneNumber}
          workspaceId="ws-1"
        />,
      )
    })
  const setOverview = (status: string, withChecklist = true) => {
    state.queries["mba.get"] = { data: overview(status, withChecklist) }
  }
  const buttonsByText = (text: string) =>
    Array.from(container.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes(text),
    ) as HTMLButtonElement[]
  const buttonByText = (text: string) => buttonsByText(text)[0]
  const click = (element: Element) =>
    act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const field = (selector: string) =>
    container.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement
  const submit = (element: Element | null) =>
    act(() => {
      element
        ?.closest("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })
  const iconButton = (label: string, index = 0) =>
    container.querySelectorAll(`button[aria-label="${label}"]`)[
      index
    ] as HTMLButtonElement
  const invalidatedKeys = () =>
    state.invalidate.mock.calls.map(([arg]) => arg.queryKey[1])
  const text = () => container.textContent ?? ""
  const precedes = (first: Element | null, second: Element | null) => {
    const nodes = Array.from(container.querySelectorAll("*"))
    return (
      first !== null &&
      second !== null &&
      nodes.indexOf(first) < nodes.indexOf(second)
    )
  }
  const slot = (name: string) =>
    Array.from(container.querySelectorAll(`[data-slot="${name}"]`))
  const hasIcon = (element: Element | null) =>
    element?.querySelector("svg") != null
  const inOrder = (nodes: (Element | null)[]) =>
    nodes.every(
      (node, index) =>
        node !== null && (index === 0 || precedes(nodes[index - 1], node)),
    )
  const textNode = (value: string) =>
    Array.from(container.querySelectorAll("*")).find(
      (node) =>
        node.textContent?.includes(value) &&
        !Array.from(node.children).some((child) =>
          child.textContent?.includes(value),
        ),
    ) ?? null

  beforeEach(() => {
    vi.clearAllMocks()
    resetState()
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    vi.useRealTimers()
    act(() => root.unmount())
    container.remove()
  })

  return {
    container,
    render,
    setOverview,
    buttonsByText,
    buttonByText,
    click,
    field,
    submit,
    iconButton,
    invalidatedKeys,
    text,
    precedes,
    slot,
    hasIcon,
    inOrder,
    textNode,
  }
}

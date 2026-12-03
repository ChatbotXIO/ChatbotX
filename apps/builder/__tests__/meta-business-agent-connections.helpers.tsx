import { act, createContext, type ReactElement, useContext } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, vi } from "vitest"
import { resetState, state } from "./meta-business-agent-panel.mocks"

// Mocks and a render harness for the "Connect your own API" suites. They wrap
// the shared factories: the shared mocks file stays untouched.

// jsdom has no PointerEvent, which the base-ui checkbox constructs on click.
if (typeof window !== "undefined" && !("PointerEvent" in window)) {
  Object.assign(window, { PointerEvent: MouseEvent })
}

type Children = { children?: React.ReactNode }
const Pass = ({ children }: Children) => <>{children}</>

/** The base-ui select as buttons: the trigger keeps its aria-label, each item is `[data-option]`. */
export const selectMock = () => {
  const ChangeContext = createContext<(value: string) => void>(() => undefined)
  return {
    Select: ({
      children,
      onValueChange,
      value,
    }: Children & {
      onValueChange: (value: string) => void
      value: string
    }) => (
      <ChangeContext.Provider value={onValueChange}>
        <div data-mock-select data-value={value}>
          {children}
        </div>
      </ChangeContext.Provider>
    ),
    SelectTrigger: ({
      children,
      "aria-label": ariaLabel,
    }: Children & { "aria-label"?: string }) => (
      <button aria-label={ariaLabel} type="button">
        {children}
      </button>
    ),
    SelectValue: () => null,
    SelectContent: Pass,
    SelectItem: ({ value, children }: Children & { value: string }) => {
      const onChange = useContext(ChangeContext)
      return (
        <button
          data-option={value}
          onClick={() => onChange(value)}
          type="button"
        >
          {children}
        </button>
      )
    },
  }
}

export const sheetMock = () => ({
  Sheet: ({ open, children }: Children & { open: boolean }) =>
    open ? <div data-testid="sheet">{children}</div> : null,
  SheetContent: Pass,
  SheetHeader: Pass,
  SheetTitle: Pass,
  SheetDescription: Pass,
})

export const IDS = { workspaceId: "ws-1", inboxId: "inbox-1" }

export const connector = (overrides: object = {}) => ({
  id: "c1",
  name: "order_status",
  description: "Looks up orders",
  baseUrl: "https://api.example.com",
  protocol: "http",
  auth: {
    type: "apiKey",
    apiKeyFields: [{ location: "header", name: "X-Api-Key", prefix: "Key " }],
    oauthCredentials: "unknown",
  },
  userAuthInjection: null,
  certificateRequired: null,
  certificate: null,
  status: "active",
  statusMessage: null,
  mcpSync: null,
  managedByChatbotx: false,
  ...overrides,
})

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

export const harness = () => {
  const container = document.createElement("div")
  let root: Root

  const render = (element: ReactElement) =>
    act(() => {
      root.render(element)
    })
  const click = (element: Element | null | undefined) =>
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const text = () => container.textContent ?? ""
  const byLabel = (label: string) =>
    Array.from(container.querySelectorAll("[aria-label]")).find(
      (element) => element.getAttribute("aria-label") === label,
    ) as HTMLInputElement
  const buttonByText = (value: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(value),
    ) as HTMLButtonElement
  const type = (element: Element | null, value: string) =>
    act(() => {
      setValue(element as HTMLInputElement, value)
    })
  /** Picks an option of the select whose trigger has this aria-label. */
  const choose = (label: string, value: string) => {
    const select = byLabel(label).closest("[data-mock-select]")
    return click(select?.querySelector(`[data-option="${value}"]`))
  }
  const invalidatedKeys = () =>
    state.invalidate.mock.calls.map(([arg]) => arg.queryKey[1])

  beforeEach(() => {
    vi.clearAllMocks()
    resetState()
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  return {
    container,
    render,
    click,
    text,
    byLabel,
    buttonByText,
    type,
    choose,
    invalidatedKeys,
  }
}

import { act, createContext, type ReactNode, useContext } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, vi } from "vitest"
import { resetState, state } from "./meta-business-agent-panel.mocks"

// Local helpers of the audience, behaviour and usage-limits dialog suites:
// a native stand-in for the base-ui Select, mutation spies on top of the
// shared react-query mock, and a small render harness.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type SelectContextValue = {
  onValueChange?: (value: string) => void
  disabled: boolean
}
const SelectContext = createContext<SelectContextValue>({ disabled: false })

type ChildrenProps = { children?: ReactNode }

export const selectMock = () => ({
  Select: ({
    children,
    value,
    onValueChange,
    disabled = false,
  }: ChildrenProps & {
    value: string | null
    onValueChange?: (value: string) => void
    disabled?: boolean
  }) => (
    <div data-slot="select" data-value={value ?? ""}>
      <SelectContext.Provider value={{ onValueChange, disabled }}>
        {children}
      </SelectContext.Provider>
    </div>
  ),
  SelectTrigger: ({ children }: ChildrenProps) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: ChildrenProps) => <>{children}</>,
  SelectItem: ({ children, value }: ChildrenProps & { value: string }) => {
    const { onValueChange, disabled } = useContext(SelectContext)
    return (
      <button
        data-item={value}
        disabled={disabled}
        onClick={() => onValueChange?.(value)}
        type="button"
      >
        {children}
      </button>
    )
  },
})

/** Makes the next `useMutation` of a procedure call this spy, and returns it. */
export const mutationSpy = (name: string) => {
  const mutate = vi.fn()
  state.mutations[name] = {
    mutate,
    isPending: false,
    options: { onSuccess: vi.fn(), onError: vi.fn() },
  }
  return mutate
}

export const mutationCallbacks = (name: string) => {
  const record = state.mutations[name]
  if (!record) {
    throw new Error(`${name} was not rendered`)
  }
  return record.options
}

export const invalidatedProcedures = () =>
  state.invalidate.mock.calls.map(([arg]) => arg.queryKey[1])

export const IDS = { workspaceId: "ws-1", inboxId: "inbox-1" }

export const dialogHarness = () => {
  const container = document.createElement("div")
  let root: Root

  const render = (element: ReactNode) => act(() => root.render(element))
  const text = () => container.textContent ?? ""
  const buttons = (label: string) =>
    Array.from(container.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes(label),
    ) as HTMLButtonElement[]
  const button = (label: string) => buttons(label)[0]
  const labelled = (label: string) =>
    Array.from(container.querySelectorAll("[aria-label]")).find(
      (element) => element.getAttribute("aria-label") === label,
    ) as HTMLButtonElement
  const click = (element: Element | null | undefined) =>
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const type = (selector: string, value: string) =>
    act(() => {
      const element = container.querySelector(selector) as
        | HTMLInputElement
        | HTMLTextAreaElement
      const prototype =
        element instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
        element,
        value,
      )
      element.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const submit = (selector: string) =>
    act(() => {
      container
        .querySelector(selector)
        ?.closest("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })
  const selectOption = (selectIndex: number, value: string) =>
    click(
      container
        .querySelectorAll('[data-slot="select"]')
        [selectIndex]?.querySelector(`[data-item="${value}"]`),
    )
  const selectValue = (selectIndex: number) =>
    container
      .querySelectorAll('[data-slot="select"]')
      [selectIndex]?.getAttribute("data-value")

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
    text,
    buttons,
    button,
    labelled,
    click,
    type,
    submit,
    selectOption,
    selectValue,
  }
}

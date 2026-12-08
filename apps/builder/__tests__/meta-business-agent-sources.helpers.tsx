import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, vi } from "vitest"
import {
  type MutationCallbacks,
  nextIntlMock,
  reactQueryMock,
  resetState,
  state,
} from "./meta-business-agent-panel.mocks"

// Websites and Files dialog suites: the shared mocks plus `mutateAsync` (the
// upload hook awaits each step) and `useFormatter` (relative times).

/** The `mutateAsync` of each mutation, keyed like `state.mutations`. */
export const asyncMutations: Record<string, ReturnType<typeof vi.fn>> = {}

export const nextIntlWithFormatterMock = () => ({
  ...nextIntlMock(),
  useFormatter: () => ({ relativeTime: () => "2 hours ago" }),
})

export const reactQueryWithAsyncMock = () => {
  const base = reactQueryMock()
  return {
    ...base,
    useMutation: (options: { __name: string } & MutationCallbacks) => {
      asyncMutations[options.__name] ??= vi.fn()
      return {
        ...base.useMutation(options),
        mutateAsync: asyncMutations[options.__name],
      }
    },
  }
}

export const IDS = { workspaceId: "ws-1", inboxId: "inbox-1" }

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

/** Renders one dialog into a container and resets the mock state around every test. */
export const dialogHarness = () => {
  const container = document.createElement("div")
  let root: Root
  beforeEach(() => {
    vi.clearAllMocks()
    resetState()
    for (const name of Object.keys(asyncMutations)) {
      delete asyncMutations[name]
    }
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (element: ReactElement) => act(() => root.render(element))
  const text = () => container.textContent ?? ""
  const buttons = (label: string) =>
    Array.from(container.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes(label),
    ) as HTMLButtonElement[]
  const click = (element: Element | null | undefined) =>
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const byLabel = (label: string, index = 0) =>
    container.querySelectorAll(`button[aria-label="${label}"]`)[index] as
      | HTMLButtonElement
      | undefined
  const field = (selector: string) =>
    container.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement
  const type = (selector: string, value: string) =>
    act(() => setValue(field(selector), value))
  const submit = () =>
    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })
  const invalidatedKeys = () =>
    state.invalidate.mock.calls.map(([arg]) => arg.queryKey[1])

  return {
    container,
    render,
    text,
    buttons,
    click,
    byLabel,
    field,
    type,
    submit,
    invalidatedKeys,
  }
}

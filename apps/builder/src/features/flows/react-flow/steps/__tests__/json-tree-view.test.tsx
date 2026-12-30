// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { JsonSourceProvider } from "../external-request/components/json-source-context"
import { JsonSourcePanel } from "../external-request/components/json-source-panel"
import { JsonTreeView } from "../external-request/components/json-tree-view"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key} ${values.count}`,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "1" }))
vi.mock("@/features/flows/actions/test-external-request-action", () => ({
  testExternalRequestAction: vi.fn(),
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

const render = (ui: React.ReactElement) => {
  act(() => {
    root.render(ui)
  })
}

const clickButtonWithText = (text: string) => {
  const button = Array.from(container.querySelectorAll("button")).find(
    (el) => el.textContent === text,
  )
  if (!button) {
    throw new Error(`No button found with text "${text}"`)
  }
  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

const clickExpandToggleFor = (labelText: string) => {
  const labelButton = Array.from(container.querySelectorAll("button")).find(
    (el) => el.textContent === labelText,
  )
  if (!labelButton?.parentElement) {
    throw new Error(`No expandable node found with label "${labelText}"`)
  }
  const toggle = labelButton.parentElement.querySelector("button[aria-label]")
  if (!toggle) {
    throw new Error(`No expand toggle found for "${labelText}"`)
  }
  act(() => {
    toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

describe("JsonTreeView", () => {
  test("emits a dot-prop path for a top-level leaf", () => {
    const onSelectPath = vi.fn()
    render(<JsonTreeView data={{ id: 123 }} onSelectPath={onSelectPath} />)

    clickButtonWithText("id")
    expect(onSelectPath).toHaveBeenCalledWith("id")
  })

  test("emits a dot-prop path for a nested array item", () => {
    const onSelectPath = vi.fn()
    render(
      <JsonTreeView
        data={{ items: [{ name: "first" }, { name: "second" }] }}
        onSelectPath={onSelectPath}
      />,
    )

    clickExpandToggleFor("items")
    clickExpandToggleFor("0")
    clickButtonWithText("name")
    expect(onSelectPath).toHaveBeenCalledWith("items.0.name")
  })

  test("writes paths with the formatter it is given, and labels the root", () => {
    const onSelectPath = vi.fn()
    render(
      <JsonTreeView
        data={{ "customer-data": { email: "a@b.co" } }}
        formatPath={(segments) => `$:${segments.join("/")}`}
        onSelectPath={onSelectPath}
        rootLabel="$"
      />,
    )

    expect(container.textContent).toContain("$")
    clickExpandToggleFor("customer-data")
    clickButtonWithText("email")
    expect(onSelectPath).toHaveBeenCalledWith("$:customer-data/email")
  })

  test("renders values as plain text, not injected HTML", () => {
    const malicious = '<img src=x onerror="window.__pwned = true">'
    render(
      <JsonTreeView data={{ comment: malicious }} onSelectPath={vi.fn()} />,
    )

    expect(container.querySelector("img")).toBeNull()
    expect(container.textContent).toContain(malicious)
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })
})

describe("External API Request's sample", () => {
  const paste = (length: number) => {
    const textarea = container.querySelector("textarea")
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(
        textarea,
        JSON.stringify(Array.from({ length }, (_, index) => index)),
      )
      textarea?.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const showsRow = (index: number) =>
    Array.from(container.querySelectorAll("button")).some(
      (button) => button.textContent === String(index),
    )

  test("stays fully shown after Show more when the sample grows", () => {
    render(
      <JsonSourceProvider>
        <JsonSourcePanel activeTargetLabel={null} onSelectPath={vi.fn()} />
      </JsonSourceProvider>,
    )
    clickButtonWithText("fields.jsonSource.title")
    paste(150)
    expect(showsRow(100)).toBe(false)

    clickButtonWithText("fields.jsonSource.showMoreCount 50")
    expect(showsRow(149)).toBe(true)

    paste(400)
    expect(showsRow(399)).toBe(true)
    expect(container.textContent).not.toContain("showMoreCount")
  })
})

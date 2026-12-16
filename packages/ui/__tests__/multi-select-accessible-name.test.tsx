import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { MultiSelect } from "../src/components/ui/sersavan/multi-select"

const noop = () => {
  // jsdom does not implement this API
}

class ResizeObserverStub {
  observe = noop
  unobserve = noop
  disconnect = noop
}

globalThis.ResizeObserver ??=
  ResizeObserverStub as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= noop

const options = [{ label: "Alpha", value: "alpha" }]

describe("MultiSelect accessible name and description", () => {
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

  const trigger = () =>
    container.querySelector("button[role=combobox]") as HTMLButtonElement

  test("keeps the generated English name and description when the caller passes none", () => {
    act(() =>
      root.render(<MultiSelect onValueChange={noop} options={options} />),
    )

    expect(trigger().getAttribute("aria-label")).toContain("Multi-select")
    expect(trigger().getAttribute("aria-describedby")).not.toContain("extra")
  })

  test("uses the caller's aria-label and appends its aria-describedby", () => {
    act(() =>
      root.render(
        <MultiSelect
          aria-describedby="extra"
          aria-label="Inbox"
          onValueChange={noop}
          options={options}
        />,
      ),
    )

    expect(trigger().getAttribute("aria-label")).toBe("Inbox")
    expect(trigger().getAttribute("aria-describedby")?.split(" ")).toContain(
      "extra",
    )
  })
})

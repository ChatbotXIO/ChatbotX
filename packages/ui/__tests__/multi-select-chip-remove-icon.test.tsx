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

/** The trigger button's rule that sizes every svg without a `size-*` class to 16 px. */
const BUTTON_SVG_SIZING = "button svg:not([class*='size-'])"

describe("MultiSelect chip remove icon", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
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

  test("keeps its own size inside the trigger, so it stays centred in the chip", () => {
    act(() => {
      root.render(
        <MultiSelect
          defaultValue={["alpha"]}
          onValueChange={noop}
          options={[{ label: "Alpha", value: "alpha" }]}
        />,
      )
    })
    const icon = container.querySelector(
      '[aria-label="Remove Alpha from selection"] svg',
    )
    expect(icon).not.toBeNull()
    expect(icon?.matches(BUTTON_SVG_SIZING)).toBe(false)
  })
})

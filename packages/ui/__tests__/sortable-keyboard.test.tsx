import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  Sortable,
  SortableContent,
  SortableItem,
  SortableItemHandle,
} from "../src/components/ui/sortable"

const ROW_HEIGHT = 40
const PAGE_HEIGHT = 1000
const LABELS: Record<string, string> = {
  a: "Alpha",
  b: "Beta",
  c: "Gamma",
}

function Harness({ onChange }: { onChange: (next: string[]) => void }) {
  const [items, setItems] = useState(["a", "b", "c"])
  return (
    <Sortable
      getItemLabel={(id) => LABELS[String(id)] ?? String(id)}
      onValueChange={(next) => {
        setItems(next)
        onChange(next)
      }}
      orientation="vertical"
      value={items}
    >
      <SortableContent render={<ul />}>
        {items.map((id, index) => (
          <SortableItem data-index={index} key={id} render={<li />} value={id}>
            <SortableItemHandle data-testid={`handle-${id}`}>
              {LABELS[id]}
            </SortableItemHandle>
          </SortableItem>
        ))}
      </SortableContent>
    </Sortable>
  )
}

const key = (target: EventTarget, code: string) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, code }),
    )
    // The keyboard sensor attaches its move/drop listeners on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

describe("Sortable keyboard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    // jsdom has no layout: each row sits under the one before it, in a page
    // tall enough that a move never needs to scroll.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const row = this.closest("li")
        const index = row
          ? Array.from(row.parentElement?.children ?? []).indexOf(row)
          : 0
        const top = index * ROW_HEIGHT
        const height = row ? ROW_HEIGHT : PAGE_HEIGHT
        return {
          x: 0,
          y: top,
          top,
          left: 0,
          width: 200,
          height,
          right: 200,
          bottom: top + height,
          toJSON: () => ({}),
        }
      },
    )
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  test("Space, ArrowDown, Space moves the item and announces it by its label", async () => {
    const onChange = vi.fn()
    act(() => root.render(<Harness onChange={onChange} />))
    const handle = container.querySelector<HTMLElement>(
      "[data-testid=handle-a]",
    )
    if (!handle) {
      throw new Error("no handle")
    }
    handle.focus()

    await key(handle, "Space")
    const liveRegion = document.body.querySelector("[role=status]")
    expect(liveRegion?.textContent).toContain('"Alpha"')

    await key(handle, "ArrowDown")
    await key(handle, "Space")

    expect(onChange).toHaveBeenCalledWith(["b", "a", "c"])
    expect(liveRegion?.textContent).toContain('"Alpha" dropped')
    expect(liveRegion?.textContent).not.toContain('"a"')
  })
})

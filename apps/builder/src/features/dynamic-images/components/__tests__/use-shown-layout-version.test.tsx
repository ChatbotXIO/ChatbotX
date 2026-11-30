import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { useShownLayoutVersion } from "../use-shown-layout-version"

let observerCallback: (() => void) | null = null
const disconnect = vi.fn()

class FakeResizeObserver {
  constructor(callback: () => void) {
    observerCallback = callback
  }
  observe() {
    // The callback is fired by the test via `notifyResize`.
  }
  disconnect = disconnect
}

const notifyResize = () => act(() => observerCallback?.())

let shown = false
let version = -1
let root: Root | null = null
let container: HTMLDivElement | null = null

function Probe() {
  const ref = useRef<HTMLDivElement>(null)
  version = useShownLayoutVersion(ref)
  return <div ref={ref} />
}

const mount = async () => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(() => root?.render(<Probe />))
}

describe("useShownLayoutVersion", () => {
  beforeEach(() => {
    observerCallback = null
    version = -1
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(
      () => (shown ? [{}] : []) as unknown as DOMRectList,
    )
  })

  afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test("goes up when a canvas mounted while hidden is shown", async () => {
    shown = false
    await mount()
    expect(version).toBe(0)

    shown = true
    notifyResize()
    expect(version).toBe(1)

    // Further resizes while visible do not remount the layers again.
    notifyResize()
    expect(version).toBe(1)
  })

  test("stays the same for a canvas that was visible from the start", async () => {
    shown = true
    await mount()

    notifyResize()
    expect(version).toBe(0)
  })

  test("goes up again when the canvas is hidden and shown once more", async () => {
    shown = true
    await mount()

    shown = false
    notifyResize()
    shown = true
    notifyResize()
    expect(version).toBe(1)
  })

  test("stops observing on unmount", async () => {
    shown = true
    await mount()
    act(() => root?.unmount())
    root = null

    expect(disconnect).toHaveBeenCalled()
  })
})

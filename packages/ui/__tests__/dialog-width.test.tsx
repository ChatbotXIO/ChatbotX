import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../src/components/ui/dialog"

/**
 * Most dialogs pass an unprefixed `max-w-*`, which replaces the default through
 * tailwind-merge. A breakpoint-prefixed default (`sm:max-w-*`) would survive the
 * merge and keep the dialog narrow on every desktop; the width is a separate
 * group and keeps the gutter on a phone.
 */
const FULL_WIDTH_CLASS = /(^|\s)w-full(\s|$)/

describe("DialogContent width", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (className?: string) => {
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent className={className}>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>,
      )
    })
  }

  const popup = () =>
    document.querySelector<HTMLElement>('[data-slot="dialog-content"]')

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("keeps a viewport gutter by default", () => {
    render()

    expect(popup()?.className).toContain("w-[calc(100%-2rem)]")
    expect(popup()?.className).toContain("max-w-lg")
  })

  test("a caller's max-width is the only one left, and keeps the gutter", () => {
    render("max-w-3xl")

    const className = popup()?.className ?? ""
    expect(className.match(/\S*max-w-\S+/g)).toEqual(["max-w-3xl"])
    expect(className).toContain("w-[calc(100%-2rem)]")
  })

  test("never falls back to a full-bleed w-full", () => {
    render("max-h-screen max-w-5xl overflow-y-scroll")

    const className = popup()?.className ?? ""
    expect(className).toContain("w-[calc(100%-2rem)]")
    expect(className).not.toMatch(FULL_WIDTH_CLASS)
  })
})

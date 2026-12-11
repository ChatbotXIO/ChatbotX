import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, test } from "vitest"
import { FollowUpFlagIcon } from "../src/features/conversations/follow-up-flag-icon"

let container: HTMLElement | null = null

afterEach(() => {
  container?.remove()
  container = null
})

const renderIcon = (className?: string): SVGElement => {
  container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<FollowUpFlagIcon className={className} />))
  const svg = container.querySelector("svg")
  if (!svg) {
    throw new Error("no icon")
  }
  return svg
}

describe("FollowUpFlagIcon", () => {
  test("is an orange flag with an outline of at least 3:1, hidden from assistive technology", () => {
    const svg = renderIcon()

    expect(svg.getAttribute("aria-hidden")).toBe("true")
    expect(svg.getAttribute("class")).toContain("fill-orange-400")
    expect(svg.getAttribute("class")).toContain("text-orange-600")
    expect(svg.getAttribute("class")).toContain("dark:text-orange-400")
  })

  test("a parent that forces the muted colour (the multi-select's option icons) does not turn it grey", () => {
    const svg = renderIcon("me-2 h-4 w-4 text-muted-foreground")

    const classes = (svg.getAttribute("class") ?? "").split(" ")
    expect(classes).toContain("text-orange-600")
    expect(classes).not.toContain("text-muted-foreground")
    expect(classes).toContain("h-4")
  })
})

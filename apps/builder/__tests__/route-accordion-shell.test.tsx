// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { RouteAccordionShell } from "@/components/route-accordion-shell"

const route = vi.hoisted(() => ({ segment: null as string | null }))

vi.mock("next/navigation", () => ({
  useSelectedLayoutSegment: () => route.segment,
}))
vi.mock("next/link", () => ({
  default: ({ children }: { children?: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock("@/components/navigation-pending", () => ({
  LinkPendingSpinner: () => null,
}))

let container: HTMLDivElement
let root: Root

const renderShell = () =>
  act(() =>
    root.render(
      <RouteAccordionShell
        basePath="/space/1/settings/channels"
        items={[
          { value: "zalo", label: "Zalo" },
          { value: "tiktok", label: "TikTok" },
        ]}
      >
        <p data-testid="page">page</p>
      </RouteAccordionShell>,
    ),
  )

const renderedPages = () => container.querySelectorAll("[data-testid=page]")

describe("RouteAccordionShell", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  // The channels index redirects `?channel=<x>` to that channel's page: an
  // unmounted index page never runs its redirect.
  test("mounts the index page while every row is collapsed", () => {
    route.segment = null

    renderShell()

    expect(renderedPages()).toHaveLength(1)
  })

  test("mounts the active row's page once, inside its panel", () => {
    route.segment = "zalo"

    renderShell()

    expect(renderedPages()).toHaveLength(1)
    expect(
      renderedPages()[0].closest("[data-slot=accordion-item]")?.textContent,
    ).toContain("Zalo")
  })
})

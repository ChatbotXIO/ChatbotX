// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { BroadcastsListShell } from "@/features/broadcasts/components/broadcasts-list-shell"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@/features/broadcasts/components/broadcast-status-panel", () => ({
  BroadcastStatusPanel: ({ open, navId }: { open: boolean; navId: string }) => (
    <nav data-open={String(open)} id={navId} />
  ),
}))

vi.mock("@/features/broadcasts/components/broadcasts-toolbar", () => ({
  BroadcastsToolbar: () => null,
}))

describe("BroadcastsListShell", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    // biome-ignore lint/suspicious/noDocumentCookie: reset the cookie the shell wrote
    document.cookie = "broadcasts_panel_state=; max-age=0; path=/"
    vi.unstubAllGlobals()
  })

  test("collapses and reopens from the title strip, remembering it", () => {
    act(() => {
      root.render(
        <BroadcastsListShell defaultPanelOpen>
          <div data-testid="list" />
        </BroadcastsListShell>,
      )
    })
    const title = container.querySelector("h2")
    const toggle = title?.parentElement?.querySelector("button")
    const list = container.querySelector('[data-testid="list"]')
    expect(title?.textContent).toBe("broadcasts.title")
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(toggle?.getAttribute("aria-controls")).toBe(
      container.querySelector("nav")?.id,
    )

    act(() => toggle?.click())

    expect(container.querySelector("nav")?.getAttribute("data-open")).toBe(
      "false",
    )
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(toggle?.getAttribute("aria-label")).toBe("actions.expand")
    expect(document.cookie).toContain("broadcasts_panel_state=false")

    act(() => toggle?.click())

    expect(container.querySelector("nav")?.getAttribute("data-open")).toBe(
      "true",
    )
    expect(document.cookie).toContain("broadcasts_panel_state=true")
    expect(container.querySelector('[data-testid="list"]')).toBe(list)
  })
})

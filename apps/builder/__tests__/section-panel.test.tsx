// @vitest-environment jsdom

import { LayersIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { SectionNavItem } from "@/components/section-panel"

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: ComponentProps<"a">) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

describe("SectionNavItem", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (disabled: boolean, isActive = true) => {
    act(() => {
      root.render(
        <SectionNavItem
          badge="Soon"
          disabled={disabled}
          disabledTooltip="Unavailable"
          href="/space/w1/ads/overview"
          icon={LayersIcon}
          isActive={isActive}
          label="Overview"
        />,
      )
    })
  }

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

  test("links to its page, with the whole label and the badge", () => {
    render(false)

    const link = container.querySelector("a")
    expect(link?.getAttribute("href")).toBe("/space/w1/ads/overview")
    expect(link?.getAttribute("aria-current")).toBe("page")
    expect(link?.textContent).toBe("OverviewSoon")
  })

  test("keeps marking the current page when disabled, so the phone row can centre it", () => {
    render(true)

    const item = container.querySelector("button")
    expect(item?.getAttribute("aria-current")).toBe("page")
    expect(item?.classList.contains("bg-foreground/10")).toBe(true)
  })

  test("is readable, focusable and not a link when disabled, and says why", async () => {
    render(true, false)

    expect(container.querySelector("a")).toBeNull()
    const item = container.querySelector<HTMLButtonElement>("button")
    expect(item?.type).toBe("button")
    expect(item?.getAttribute("aria-disabled")).toBe("true")
    expect(item?.hasAttribute("disabled")).toBe(false)
    expect(item?.hasAttribute("aria-current")).toBe(false)
    expect(item?.textContent).toContain("Overview")

    act(() => item?.focus())

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Unavailable"),
    )
  })
})

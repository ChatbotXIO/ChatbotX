// @vitest-environment jsdom

import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const route = vi.hoisted(() => ({
  pathname: "/space/1/flows",
  pendingLink: null as string | null,
}))

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
}))

vi.mock("next/link", async () => {
  const { createContext, useContext } = await import("react")
  const LinkHref = createContext("")
  return {
    default: ({ children, href, ...rest }: ComponentProps<"a">) => (
      <LinkHref.Provider value={href ?? ""}>
        <a href={href} onClick={(event) => event.preventDefault()} {...rest}>
          {children}
        </a>
      </LinkHref.Provider>
    ),
    useLinkStatus: () => ({
      pending: useContext(LinkHref) === route.pendingLink,
    }),
  }
})

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { AppTab } = await import("@/components/app-tab")
const { NavigationPendingBoundary, NavigationPendingProvider } = await import(
  "@/components/navigation-pending"
)
const { WorkspaceSectionShell } = await import(
  "@/features/section-menus/workspace-section-shell"
)

class FakeResizeObserver {
  observe = vi.fn()
  disconnect = vi.fn()
}

describe("WorkspaceSectionShell inside the navigation boundary", () => {
  let container: HTMLDivElement
  let root: Root

  // Cancels jsdom's own navigation; the provider still sees the click.
  const link = (href: string) => (
    <a href={href} onClick={(event) => event.preventDefault()}>
      {href}
    </a>
  )

  // The layout's nesting: the shell around the boundary around the page.
  const render = (pathname: string) => {
    route.pathname = pathname
    window.history.replaceState(null, "", pathname)
    act(() => {
      root.render(
        <NavigationPendingProvider>
          {link("/space/1/inbox")}
          {/* As in the sidebar: outside the shell. */}
          <div data-testid="sidebar">
            {link("/space/1/flows")}
            {link("/space/1/ads/overview")}
          </div>
          <WorkspaceSectionShell
            defaultOpenSections={{ ads: true, automation: true }}
            hiddenFeatures={new Set()}
            networksWithConnection={new Set()}
            permissions={{ superAdmin: true }}
            scheduledForDeletion={false}
            workspaceId="1"
          >
            <NavigationPendingBoundary>
              <AppTab
                tabs={[
                  { label: "Flows", href: "/space/1/flows", isActive: true },
                  { label: "Tags", href: "/space/1/tags", isActive: false },
                ]}
              />
              <input data-testid="page" />
              {link("/space/1/flows/12")}
              {link("/space/1/triggers/create")}
            </NavigationPendingBoundary>
          </WorkspaceSectionShell>
        </NavigationPendingProvider>,
      )
    })
  }

  const element = (selector: string) => {
    const found = container.querySelector(selector)
    if (!found) {
      throw new Error(`${selector} not rendered`)
    }
    return found
  }
  const follow = (href: string, scope: Element = container) => {
    act(() => {
      scope.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)?.click()
    })
  }
  const page = () =>
    container.querySelector<HTMLInputElement>('[data-testid="page"]')
  const typeDraft = () => {
    const input = page()
    if (!input) {
      throw new Error("page input not rendered")
    }
    input.value = "draft"
    return input
  }
  const pageIsCovered = () => page()?.closest(".contents, .hidden")
  const skeleton = () => container.querySelector('[role="status"]')
  const panel = () => container.querySelector("aside")
  const currentInPanel = () =>
    panel()?.querySelector('[aria-current="page"]')?.textContent

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    route.pendingLink = null
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  test.each([
    ["a panel link", "/space/1/triggers", "aside", "triggers.title"],
    [
      "an in-page link",
      "/space/1/triggers/create",
      ".contents:has(> input)",
      "triggers.title",
    ],
  ])("%s keeps the menu and loads inside the content column", (_case, href, scope, current) => {
    render("/space/1/flows")
    const input = typeDraft()
    const aside = panel()

    follow(href, element(scope))

    expect(panel()).toBe(aside)
    expect(currentInPanel()).toBe(current)
    expect(skeleton()?.parentElement).toBe(
      pageIsCovered()?.parentElement ?? null,
    )
    expect(aside?.contains(skeleton())).toBe(false)
    expect(pageIsCovered()?.className).toBe("hidden")
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("the flow editor loads full screen, without the section menu", () => {
    render("/space/1/flows")
    const input = typeDraft()

    follow("/space/1/flows/12")

    expect(panel()).toBeNull()
    expect(container.querySelector("h2")).toBeNull()
    expect(container.querySelector("nav")).toBeNull()
    expect(skeleton()?.parentElement?.hasAttribute("data-full-bleed")).toBe(
      true,
    )
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("leaving the section removes the menu at once and keeps the page", () => {
    render("/space/1/flows")
    const input = typeDraft()

    follow("/space/1/inbox")

    expect(panel()).toBeNull()
    expect(skeleton()).not.toBeNull()
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("entering the section shows its menu at once and keeps the page", () => {
    render("/space/1/inbox")
    const input = typeDraft()
    expect(panel()).toBeNull()

    follow("/space/1/flows", element('[data-testid="sidebar"]'))

    expect(currentInPanel()).toBe("flows.title")
    expect(skeleton()).not.toBeNull()
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("moves between Automation and Ads without remounting the page", () => {
    render("/space/1/flows")
    const input = typeDraft()
    const title = () => container.querySelector("h2")?.textContent

    follow("/space/1/ads/overview", element('[data-testid="sidebar"]'))

    expect(title()).toBe("ads.title")
    expect(currentInPanel()).toBe("ads.nav.overview")
    expect(skeleton()).not.toBeNull()
    expect(page()).toBe(input)

    follow("/space/1/flows", element('[data-testid="sidebar"]'))
    render("/space/1/ads/overview")

    expect(page()).toBe(input)
    follow("/space/1/flows", element('[data-testid="sidebar"]'))

    expect(title()).toBe("automation.title")
    expect(currentInPanel()).toBe("flows.title")
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("a cancelled navigation restores the same page and menu", () => {
    render("/space/1/flows")
    const input = typeDraft()
    follow("/space/1/inbox")

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(skeleton()).toBeNull()
    expect(currentInPanel()).toBe("flows.title")
    expect(pageIsCovered()?.className).toBe("contents")
    expect(page()).toBe(input)
    expect(input.value).toBe("draft")
  })

  test("a Flows tab switch swaps only the content below the strip", () => {
    render("/space/1/flows")
    route.pendingLink = "/space/1/tags"
    follow("/space/1/tags")
    render("/space/1/flows")

    expect(skeleton()?.className).toContain("[&~*]:hidden")
    // The page is the skeleton's later sibling, so the CSS above hides it.
    expect(skeleton()?.parentElement).toBe(page()?.parentElement)
    expect(panel()).not.toBeNull()
    expect(pageIsCovered()?.className).toBe("contents")
  })
})

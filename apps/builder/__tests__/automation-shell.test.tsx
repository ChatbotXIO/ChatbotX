// @vitest-environment jsdom

import { Card } from "@chatbotx.io/ui/components/ui/card"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { PermissionsInput } from "@/lib/auth/permission-routes"

const route = vi.hoisted(() => ({ pathname: "/space/w1/flows" }))

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
}))

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: ComponentProps<"a">) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { WorkspaceSectionShell } = await import(
  "@/features/section-menus/workspace-section-shell"
)

const observers = new Map<() => void, Element[]>()

class FakeResizeObserver {
  private readonly callback: () => void

  constructor(callback: () => void) {
    this.callback = callback
  }

  observe(target: Element) {
    observers.set(this.callback, [
      ...(observers.get(this.callback) ?? []),
      target,
    ])
  }

  disconnect() {
    observers.delete(this.callback)
  }
}

describe("WorkspaceSectionShell on Automation", () => {
  let container: HTMLDivElement
  let root: Root

  const render = ({
    pathname = "/space/w1/flows",
    permissions = { superAdmin: true },
    defaultPanelOpen = true,
    defaultAdsOpen = true,
    scheduledForDeletion = false,
    withCards = false,
  }: {
    pathname?: string
    permissions?: PermissionsInput
    defaultPanelOpen?: boolean
    defaultAdsOpen?: boolean
    scheduledForDeletion?: boolean
    withCards?: boolean
  } = {}) => {
    route.pathname = pathname
    act(() => {
      root.render(
        <WorkspaceSectionShell
          defaultOpenSections={{
            ads: defaultAdsOpen,
            automation: defaultPanelOpen,
          }}
          hiddenFeatures={new Set()}
          networksWithConnection={new Set()}
          permissions={permissions}
          scheduledForDeletion={scheduledForDeletion}
          workspaceId="w1"
        >
          <div data-testid="page" />
          {withCards && (
            <>
              <Card data-testid="frame" pageFrame>
                <Card data-testid="nested" />
              </Card>
              <Card data-testid="unmarked" />
            </>
          )}
        </WorkspaceSectionShell>,
      )
    })
  }

  const panel = () => container.querySelector("aside")
  const phoneRow = () =>
    container.querySelector<HTMLElement>(":scope > div > div > nav")
  const title = () => container.querySelector("h2")
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const click = (label: string) => {
    act(() => {
      button(label)?.click()
    })
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    observers.clear()
    // biome-ignore lint/suspicious/noDocumentCookie: reset the cookies the shell wrote
    document.cookie = "automation_panel_state=; max-age=0; path=/"
    // biome-ignore lint/suspicious/noDocumentCookie: reset the cookies the shell wrote
    document.cookie = "ads_panel_state=; max-age=0; path=/"
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test.each([
    ["a page outside the section", "/space/w1/inbox", { superAdmin: true }],
    ["a family the member cannot see", "/space/w1/flows", { triggers: true }],
    // The comment lists check membership only, so this deep link is reachable.
    ["a deep link without flows", "/space/w1/fb-comments", { triggers: true }],
  ])("leaves %s unchanged", (_case, pathname, permissions) => {
    render({ pathname, permissions })

    expect(container.innerHTML).toBe(
      '<div class="contents"><div class="contents"><div class="contents"><div class="contents"><div data-testid="page"></div></div></div></div></div>',
    )
  })

  test("lists the visible items and marks the current one in both menus", () => {
    render({
      pathname: "/space/w1/triggers",
      permissions: { flows: true, triggers: true },
    })

    const hrefs = (scope: Element | null) =>
      Array.from(scope?.querySelectorAll("a") ?? [], (anchor) =>
        anchor.getAttribute("href"),
      )
    const expected = [
      "/space/w1/flows",
      "/space/w1/fb-comments",
      "/space/w1/triggers",
    ]
    expect(hrefs(panel())).toEqual(expected)
    expect(hrefs(phoneRow())).toEqual(expected)
    expect(
      Array.from(
        container.querySelectorAll("a[aria-current='page']"),
        (anchor) => anchor.textContent,
      ),
    ).toEqual(["triggers.title", "triggers.title"])
  })

  test("marks every item with an icon in both menus", () => {
    render()

    const icons = [
      ["/space/w1/flows", "lucide-workflow"],
      ["/space/w1/fb-comments", "lucide-message-square-text"],
      ["/space/w1/automated-responses", "lucide-atom"],
      ["/space/w1/sequences", "lucide-chevrons-right"],
      ["/space/w1/triggers", "lucide-lightbulb"],
      ["/space/w1/webhooks", "lucide-webhook"],
    ]
    for (const menu of [panel(), phoneRow()]) {
      const links = Array.from(menu?.querySelectorAll("a") ?? [])
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        icons.map(([href]) => href),
      )
      for (const [index, link] of links.entries()) {
        const icon = link.firstElementChild
        expect(icon?.classList).toContain(icons[index][1])
        expect(icon?.getAttribute("aria-hidden")).toBe("true")
      }
    }
  })

  test("collapses and reopens from the title strip, remembering it in its own cookie", () => {
    render()
    expect(title()?.textContent).toBe("automation.title")
    expect(button("actions.expand")).toBeNull()
    const toggle = button("actions.collapse")
    const page = container.querySelector('[data-testid="page"]')
    expect(title()?.parentElement?.contains(toggle)).toBe(true)
    // Wide screens only: narrower ones have the row instead.
    expect(toggle?.classList.contains("hidden")).toBe(true)
    expect(toggle?.classList.contains("xl:inline-flex")).toBe(true)

    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(toggle?.getAttribute("aria-controls")).toBe(
      panel()?.querySelector("nav")?.id,
    )

    click("actions.collapse")

    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    // The column stays, as a rail of icons named for screen readers.
    const rail = Array.from(panel()?.querySelectorAll("a") ?? [])
    expect(rail).toHaveLength(6)
    // The name stays for screen readers; only the layout hides it.
    expect(rail[0]?.textContent).toBe("flows.title")
    expect(rail[0]?.querySelector("span")?.classList).toContain("sr-only")
    expect(rail[0]?.getAttribute("aria-current")).toBe("page")
    expect(rail.every((link) => link.querySelector("svg"))).toBe(true)
    expect(document.cookie).toContain("automation_panel_state=false")
    expect(document.cookie).not.toContain("broadcasts_panel_state")
    // The same button, so keyboard focus stays on it.
    expect(button("actions.expand")).toBe(toggle)
    expect(container.querySelector('[data-testid="page"]')).toBe(page)

    click("actions.expand")

    expect(panel()?.classList.contains("hidden")).toBe(true)
    expect(panel()?.classList.contains("lg:block")).toBe(true)
    expect(container.querySelector('[data-testid="page"]')).toBe(page)
    expect(document.cookie).toContain("automation_panel_state=true")
  })

  test("keeps each section's open state apart, without a reload", () => {
    render({ defaultAdsOpen: false })
    expect(button("actions.collapse")).not.toBeNull()

    render({ pathname: "/space/w1/ads/overview" })
    expect(panel()?.querySelector("h3")?.classList).toContain("hidden")
    click("actions.expand")
    expect(document.cookie).toContain("ads_panel_state=true")
    expect(document.cookie).not.toContain("automation_panel_state")
    click("actions.collapse")

    render({ pathname: "/space/w1/flows" })
    expect(button("actions.collapse")).not.toBeNull()
    render({ pathname: "/space/w1/ads/leads/create" })
    expect(button("actions.expand")).not.toBeNull()
  })

  test("names a rail item, with its Soon badge, in a tooltip", async () => {
    render({ pathname: "/space/w1/ads/overview", defaultAdsOpen: false })
    const item = panel()?.querySelector<HTMLAnchorElement>(
      'a[href="/space/w1/ads/audiences"]',
    )
    expect(item?.querySelector("span")?.classList).toContain("sr-only")

    act(() => item?.focus())

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.nav.audiences · ads.nav.soon",
      ),
    )
  })

  test("keeps disabled rail items disabled, explaining why", async () => {
    render({
      pathname: "/space/w1/ads/overview",
      defaultAdsOpen: false,
      scheduledForDeletion: true,
    })
    const current = panel()?.querySelector<HTMLButtonElement>(
      'button[aria-current="page"]',
    )
    expect(panel()?.querySelectorAll("a")).toHaveLength(0)
    expect(current?.getAttribute("aria-disabled")).toBe("true")
    expect(current?.textContent).toBe("ads.nav.overview")

    act(() => current?.focus())

    // On the rail the tooltip names the item too.
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.nav.overview ·workspace.deletion.navDisabledTooltip",
      ),
    )
  })

  test("shows the Ads groups, Soon badges and the current item", () => {
    render({ pathname: "/space/w1/ads/campaigns" })

    expect(title()?.textContent).toBe("ads.title")
    expect(
      Array.from(panel()?.querySelectorAll("h3") ?? [], (h) => h.textContent),
    ).toEqual([
      "ads.nav.groupResources",
      "ads.nav.groupTracking",
      "ads.nav.groupSettings",
    ])
    expect(panel()?.querySelector('[aria-current="page"]')?.textContent).toBe(
      "ads.nav.adPerformance",
    )
    expect(
      panel()?.querySelector('a[href="/space/w1/ads/audiences"]')?.textContent,
    ).toBe("ads.nav.audiencesads.nav.soon")
    // Creatives is a page of its own now: no Soon badge.
    expect(
      panel()?.querySelector('a[href="/space/w1/ads/creatives"]')?.textContent,
    ).toBe("ads.nav.creatives")
    expect(phoneRow()?.querySelectorAll("a")).toHaveLength(11)
  })

  test("disables every Ads item, on both menus, for a workspace scheduled for deletion", async () => {
    render({
      pathname: "/space/w1/ads/overview",
      scheduledForDeletion: true,
    })

    for (const menu of [panel(), phoneRow()]) {
      expect(menu?.querySelectorAll("a")).toHaveLength(0)
      expect(menu?.querySelectorAll("[aria-disabled='true']")).toHaveLength(11)
      expect(menu?.querySelector('[aria-current="page"]')?.textContent).toBe(
        "ads.nav.overview",
      )
    }

    act(() =>
      panel()?.querySelector<HTMLButtonElement>("[aria-disabled]")?.focus(),
    )
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "workspace.deletion.navDisabledTooltip",
      ),
    )
  })

  test.each([
    ["Automation", "/space/w1/flows", "flat"],
    ["Ads", "/space/w1/ads/overview", null],
    ["a page outside a section", "/space/w1/inbox", null],
    ["the flow editor", "/space/w1/flows/12", null],
  ])("lays the page frame card out for %s", (_case, pathname, surface) => {
    render({ pathname, withCards: true })

    const card = (testId: string) =>
      container.querySelector(`[data-testid="${testId}"]`)
    expect(
      card("frame")
        ?.closest("[data-card-surface]")
        ?.getAttribute("data-card-surface") ?? null,
    ).toBe(surface)
    // jsdom applies no CSS: only a card marked as the page frame carries the
    // rules that react to the surface.
    expect(card("frame")?.className).toContain("card-surface=flat")
    for (const testId of ["nested", "unmarked"]) {
      expect(card(testId)?.className).not.toContain("card-surface=flat")
    }
  })

  test("shows no menu on the Google Ads page", () => {
    render({ pathname: "/space/w1/ads/connections/google-ads" })

    expect(title()).toBeNull()
    expect(panel()).toBeNull()
  })

  test.each([
    true,
    false,
  ])("keeps the phone row when the panel cookie says open=%s", (defaultPanelOpen) => {
    render({ defaultPanelOpen })

    expect(
      panel()?.querySelector("a span")?.classList.contains("sr-only"),
    ).toBe(!defaultPanelOpen)
    expect(phoneRow()?.querySelectorAll("a")).toHaveLength(6)
  })

  test("scrolls only the phone row to the active item", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        return this.getAttribute("aria-current")
          ? new DOMRect(500, 0, 100, 0)
          : new DOMRect(0, 0, 300, 0)
      },
    )
    render({ pathname: "/space/w1/webhooks" })

    // The link alone resizes later (web font), so it must be observed too.
    const current = phoneRow()?.querySelector('[aria-current="page"]')
    act(() => {
      for (const [notify, targets] of observers) {
        if (current && targets.includes(current)) {
          notify()
        }
      }
    })

    expect(phoneRow()?.scrollLeft).toBe(400)
  })
})

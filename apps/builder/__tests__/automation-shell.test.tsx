// @vitest-environment jsdom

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

const { AutomationShell } = await import(
  "@/features/automation/components/automation-shell"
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

describe("AutomationShell", () => {
  let container: HTMLDivElement
  let root: Root

  const render = ({
    pathname = "/space/w1/flows",
    permissions = { superAdmin: true },
    defaultPanelOpen = true,
  }: {
    pathname?: string
    permissions?: PermissionsInput
    defaultPanelOpen?: boolean
  } = {}) => {
    route.pathname = pathname
    act(() => {
      root.render(
        <AutomationShell
          defaultPanelOpen={defaultPanelOpen}
          permissions={permissions}
          workspaceId="w1"
        >
          <div data-testid="page" />
        </AutomationShell>,
      )
    })
  }

  const panel = () => container.querySelector("aside")
  const phoneRow = () =>
    container.querySelector<HTMLElement>(":scope > div > nav")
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
      '<div class="contents"><div class="contents"><div data-testid="page"></div></div></div>',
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

  test("collapses and reopens, remembering it in its own cookie", () => {
    render()
    expect(button("actions.expand")).toBeNull()

    click("actions.collapse")

    expect(panel()).toBeNull()
    expect(document.cookie).toContain("automation_panel_state=false")
    expect(document.cookie).not.toContain("broadcasts_panel_state")
    const expand = button("actions.expand")
    expect(expand?.nextElementSibling).toBe(
      container.querySelector('[data-testid="page"]'),
    )
    // Desktop only: phones have the row instead.
    expect(expand?.classList.contains("hidden")).toBe(true)
    expect(expand?.classList.contains("md:flex")).toBe(true)

    click("actions.expand")

    expect(panel()?.classList.contains("hidden")).toBe(true)
    expect(panel()?.classList.contains("md:flex")).toBe(true)
    expect(document.cookie).toContain("automation_panel_state=true")
  })

  test.each([
    true,
    false,
  ])("keeps the phone row when the panel cookie says open=%s", (defaultPanelOpen) => {
    render({ defaultPanelOpen })

    expect(panel() !== null).toBe(defaultPanelOpen)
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

// @vitest-environment jsdom

import {
  SidebarProvider,
  useSidebar,
} from "@chatbotx.io/ui/components/ui/sidebar"
import { setViewportWidth } from "@chatbotx.io/vitest-config/setup-dom"
import { MegaphoneIcon, UsersIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const route = vi.hoisted(() => ({ pathname: "/space/w1/ads/overview" }))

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

const { NavMain } = await import("@/components/nav-main")
const { SidebarSectionMenu } = await import("@/components/sidebar-section-menu")

const MENUS = [
  {
    routePrefix: "/space/w1/ads/",
    title: "Ads",
    backLabel: "Main menu",
    groups: [
      {
        label: "Tracking",
        items: [
          {
            title: "Overview",
            url: "/space/w1/ads/overview",
            icon: MegaphoneIcon,
          },
          { title: "Leads", url: "/space/w1/ads/leads", icon: UsersIcon },
        ],
      },
    ],
  },
]

const MAIN_ITEMS = [
  { title: "Inbox", url: "/space/w1/inbox" },
  { title: "Contacts", url: "/space/w1/contacts" },
  { title: "Ads hub", url: "/space/w1/ads/overview" },
]

describe("SidebarSectionMenu", () => {
  let container: HTMLDivElement
  let root: Root
  let setOpenMobile: ((value: boolean) => void) | undefined
  let openMobile = false

  function Probe() {
    const state = useSidebar()
    openMobile = state.openMobile
    setOpenMobile = state.setOpenMobile
    return null
  }

  const render = (disabled = false) =>
    act(() => {
      root.render(
        <SidebarProvider>
          <SidebarSectionMenu disabled={disabled} menus={MENUS}>
            <NavMain items={MAIN_ITEMS} />
          </SidebarSectionMenu>
          <Probe />
        </SidebarProvider>,
      )
    })

  const links = () =>
    Array.from(container.querySelectorAll("a")).map((a) => a.textContent)
  const back = () =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Main menu"),
    )
  const click = (element: Element | undefined | null) =>
    act(() => {
      element?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
    })
  const goto = (pathname: string) => {
    route.pathname = pathname
    render()
  }

  const swallowNavigation = (event: Event) => event.preventDefault()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    route.pathname = "/space/w1/ads/overview"
    document.documentElement.dir = "ltr"
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    document.addEventListener("click", swallowNavigation)
    setViewportWidth(1440)
  })

  afterEach(() => {
    document.removeEventListener("click", swallowNavigation)
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("derives the section menu from the route", () => {
    render()

    expect(links()).toEqual(["Overview", "Leads"])
    expect(container.textContent).toContain("Tracking")
    expect(container.querySelector("nav[aria-label='Ads']")).not.toBeNull()
  })

  test("an item with a badge shows it after its title", () => {
    act(() => {
      root.render(
        <SidebarProvider>
          <SidebarSectionMenu
            menus={[
              {
                ...MENUS[0],
                groups: [
                  {
                    items: [
                      {
                        title: "Campaigns",
                        url: "/space/w1/ads/campaigns",
                        icon: UsersIcon,
                        badge: "Soon",
                      },
                    ],
                  },
                ],
              },
            ]}
          >
            <NavMain items={MAIN_ITEMS} />
          </SidebarSectionMenu>
        </SidebarProvider>,
      )
    })

    expect(links()).toEqual(["CampaignsSoon"])
  })

  test("marks the active page with aria-current and the others without", () => {
    route.pathname = "/space/w1/ads/leads/create"
    render()

    const [overview, leads] = Array.from(container.querySelectorAll("a"))
    expect(leads?.getAttribute("aria-current")).toBe("page")
    expect(overview?.hasAttribute("aria-current")).toBe(false)
  })

  test("shows the main menu outside the section prefix", () => {
    route.pathname = "/space/w1/inbox"
    render()

    expect(links()).toEqual(["Inbox", "Contacts", "Ads hub"])
    expect(back()).toBeUndefined()
  })

  test("Back shows the main menu without navigating and focuses its first item", () => {
    render()

    click(back())

    expect(route.pathname).toBe("/space/w1/ads/overview")
    expect(links()).toEqual(["Inbox", "Contacts", "Ads hub"])
    expect(document.activeElement?.textContent).toBe("Inbox")
  })

  test("the override resets on a pathname change, and stays reset on browser back to the same page", () => {
    render()
    click(back())
    expect(links()).toEqual(["Inbox", "Contacts", "Ads hub"])

    // Link click to another page, then browser back to the Ads page.
    goto("/space/w1/inbox")
    expect(links()).toEqual(["Inbox", "Contacts", "Ads hub"])
    goto("/space/w1/ads/overview")

    expect(links()).toEqual(["Overview", "Leads"])
  })

  test("following a main-menu link into the section clears the override even on the same pathname", () => {
    render()
    click(back())
    expect(links()).toEqual(["Inbox", "Contacts", "Ads hub"])

    click(
      Array.from(container.querySelectorAll("a")).find(
        (a) => a.textContent === "Ads hub",
      ),
    )

    expect(route.pathname).toBe("/space/w1/ads/overview")
    expect(links()).toEqual(["Overview", "Leads"])
  })

  test("Back keeps focus in the main menu when every main item is disabled", () => {
    // Disabled items render no anchor, so there is no link to focus.
    act(() => {
      root.render(
        <SidebarProvider>
          <SidebarSectionMenu menus={MENUS}>
            <NavMain
              items={MAIN_ITEMS.map((item) => ({ ...item, disabled: true }))}
            />
          </SidebarSectionMenu>
        </SidebarProvider>,
      )
    })
    click(back())

    expect(document.activeElement?.getAttribute("data-sidebar")).toBe(
      "menu-button",
    )
    expect(document.activeElement?.textContent).toBe("Inbox")
  })

  test("the override resets when the next page is another Ads page", () => {
    render()
    click(back())

    goto("/space/w1/ads/leads")

    expect(links()).toEqual(["Overview", "Leads"])
  })

  test("with the rail collapsed Back and every item still render an icon and a name", () => {
    // The Base UI tooltip does not open in jsdom, so the tooltip text itself is
    // left to the browser check; here each control keeps an icon and a name.
    act(() => {
      root.render(
        <SidebarProvider defaultOpen={false}>
          <SidebarSectionMenu menus={MENUS}>
            <NavMain items={MAIN_ITEMS} />
          </SidebarSectionMenu>
        </SidebarProvider>,
      )
    })

    expect(back()?.querySelector("svg")).not.toBeNull()
    expect(back()?.textContent).toBe("Main menu")
    for (const anchor of Array.from(container.querySelectorAll("a"))) {
      expect(anchor.querySelector("svg")).not.toBeNull()
      expect(anchor.textContent).not.toBe("")
    }
  })

  test("on mobile Back keeps the sheet open and following a link closes it", () => {
    setViewportWidth(375)
    render()
    act(() => {
      setOpenMobile?.(true)
    })
    expect(openMobile).toBe(true)

    click(back())
    expect(openMobile).toBe(true)

    click(
      Array.from(container.querySelectorAll("a")).find(
        (a) => a.textContent === "Inbox",
      ),
    )
    expect(openMobile).toBe(false)
  })

  test("renders section items disabled for a workspace scheduled for deletion", () => {
    render(true)

    expect(container.querySelectorAll("a")).toHaveLength(0)
    const disabled = container.querySelectorAll("[aria-disabled='true']")
    expect(disabled).toHaveLength(2)
  })
})

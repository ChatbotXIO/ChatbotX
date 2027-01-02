// @vitest-environment jsdom

import type {
  AdvertisingNetwork,
  HiddenFeature,
  WorkspaceMemberPermissions,
} from "@chatbotx.io/database/partials"
import {
  SidebarProvider,
  useSidebar,
} from "@chatbotx.io/ui/components/ui/sidebar"
import { setViewportWidth } from "@chatbotx.io/vitest-config/setup-dom"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const route = vi.hoisted(() => ({ pathname: "/space/w1/inbox" }))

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

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}))
vi.mock("@/components/brand-icon", () => ({ BrandIcon: () => null }))
vi.mock("@/components/nav-help", () => ({ NavHelp: () => null }))
vi.mock("@/components/nav-usage", () => ({ NavUsage: () => null }))
vi.mock("@/components/nav-user", () => ({ NavUser: () => null }))
vi.mock("@/components/workspace-switcher", () => ({
  WorkspaceSwitcher: () => null,
}))

const { AppSidebar } = await import("@/components/app-sidebar")

describe("AppSidebar section items", () => {
  let container: HTMLDivElement
  let root: Root
  let sidebar: ReturnType<typeof useSidebar>

  function Probe() {
    sidebar = useSidebar()
    return null
  }

  const render = (
    permissions: Partial<WorkspaceMemberPermissions>,
    pathname = "/space/w1/inbox",
    scheduledForDeletion = false,
    ads: {
      hidden?: HiddenFeature[]
      connected?: AdvertisingNetwork[]
    } = {},
  ) => {
    route.pathname = pathname
    act(() => {
      root.render(
        <SidebarProvider>
          <AppSidebar
            adsNetworksWithConnection={new Set(ads.connected)}
            allWorkspaces={[]}
            callHistoryNavVisible={false}
            hiddenFeatures={new Set(ads.hidden)}
            permissions={permissions as WorkspaceMemberPermissions}
            quota={{
              metrics: [],
              planName: "",
              planStatus: "active",
              trialEndsAt: null,
            }}
            scheduledForDeletion={scheduledForDeletion}
            workspaceId="w1"
          />
          <Probe />
        </SidebarProvider>,
      )
    })
  }

  const link = (title: string) =>
    Array.from(container.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === title,
    )

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    setViewportWidth(1440)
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

  test("replaces the five separate items with one that opens the first visible page", () => {
    render({ superAdmin: true })

    expect(link("automation.title")?.getAttribute("href")).toBe(
      "/space/w1/flows",
    )
    for (const title of [
      "fields.flows.label",
      "keywords.title",
      "sequences.title",
      "triggers.title",
      "webhooks.title",
    ]) {
      expect(link(title)).toBeUndefined()
    }

    render({ webhooks: true })
    expect(link("automation.title")?.getAttribute("href")).toBe(
      "/space/w1/webhooks",
    )
  })

  test.each([
    "/space/w1/inbox",
    "/space/w1/flows",
  ])("is hidden from a member with no Automation permission on %s", (pathname) => {
    render({}, pathname)

    expect(link("automation.title")).toBeUndefined()
  })

  test("is active on the section's pages only", () => {
    const current = () => link("automation.title")?.getAttribute("aria-current")

    render({ superAdmin: true }, "/space/w1/tiktok-comments/9/edit")
    expect(current()).toBe("page")

    render({ superAdmin: true }, "/space/w1/inbound-webhooks/5")
    expect(current()).toBe("page")

    render({ superAdmin: true }, "/space/w1/flows-archive")
    expect(current()).toBeNull()
  })

  test("stays disabled for a workspace scheduled for deletion", () => {
    render({ superAdmin: true }, "/space/w1/flows", true)

    expect(link("automation.title")).toBeUndefined()
    const disabled = Array.from(
      container.querySelectorAll("[aria-disabled='true']"),
    ).map((element) => element.textContent)
    expect(disabled).toContain("automation.title")
  })

  const adsLink = () => link("ads.titlefields.beta")

  test("opens Ads on the first visible page, with its icon and Beta badge, in the main menu", () => {
    render({ superAdmin: true }, "/space/w1/ads/overview")

    expect(adsLink()?.getAttribute("href")).toBe("/space/w1/ads/overview")
    expect(adsLink()?.querySelector("svg")).not.toBeNull()
    // The section's own menu is beside the page, not in the sidebar.
    expect(link("automation.title")).toBeDefined()
    expect(link("ads.nav.overview")).toBeUndefined()

    render({})
    expect(adsLink()?.getAttribute("href")).toBe("/space/w1/ads/leads")
  })

  test("is hidden when no Ads page is visible, and kept for a remaining connection", () => {
    render({ superAdmin: true }, "/space/w1/inbox", false, { hidden: ["ads"] })
    expect(adsLink()).toBeUndefined()

    render({ superAdmin: true }, "/space/w1/inbox", false, {
      hidden: ["ads"],
      connected: ["meta"],
    })
    expect(adsLink()?.getAttribute("href")).toBe(
      "/space/w1/ads/click-to-message",
    )
  })

  test("is active on every Ads page", () => {
    const current = (pathname: string) => {
      render({ superAdmin: true }, pathname)
      return adsLink()?.getAttribute("aria-current")
    }

    expect(current("/space/w1/ads/campaigns")).toBe("page")
    expect(current("/space/w1/ads/leads/7")).toBe("page")
    expect(current("/space/w1/ads/connections/google-ads")).toBe("page")
    expect(current("/space/w1/inbox")).toBeNull()
  })

  test("disables Ads for a workspace scheduled for deletion", () => {
    render({ superAdmin: true }, "/space/w1/ads/overview", true)

    expect(adsLink()).toBeUndefined()
    const disabled = Array.from(
      container.querySelectorAll("[aria-disabled='true']"),
    ).map((element) => element.textContent)
    expect(disabled).toContain("ads.titlefields.beta")
  })

  test("following Ads in the phone sheet closes it", () => {
    setViewportWidth(375)
    render({ superAdmin: true })
    act(() => sidebar.setOpenMobile(true))
    // The sheet is portalled out of the container.
    const inSheet = Array.from(document.body.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "ads.titlefields.beta",
    )
    const swallow = (event: Event) => event.preventDefault()
    document.addEventListener("click", swallow)

    act(() => inSheet?.click())

    document.removeEventListener("click", swallow)
    expect(inSheet).toBeDefined()
    expect(sidebar.openMobile).toBe(false)
  })

  test("keeps each item's name on the collapsed rail", () => {
    render({ superAdmin: true }, "/space/w1/ads/overview")
    act(() => sidebar.setOpen(false))

    expect(sidebar.state).toBe("collapsed")
    // Names stay in the tree for screen readers; only the layout hides them.
    expect(adsLink()?.getAttribute("aria-current")).toBe("page")
    expect(link("automation.title")).toBeDefined()
  })
})

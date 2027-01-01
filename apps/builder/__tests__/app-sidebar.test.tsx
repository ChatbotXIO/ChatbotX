// @vitest-environment jsdom

import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { SidebarProvider } from "@chatbotx.io/ui/components/ui/sidebar"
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

describe("AppSidebar Automation item", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (
    permissions: Partial<WorkspaceMemberPermissions>,
    pathname = "/space/w1/inbox",
    scheduledForDeletion = false,
  ) => {
    route.pathname = pathname
    act(() => {
      root.render(
        <SidebarProvider>
          <AppSidebar
            adsNetworksWithConnection={new Set()}
            allWorkspaces={[]}
            callHistoryNavVisible={false}
            hiddenFeatures={new Set()}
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
})

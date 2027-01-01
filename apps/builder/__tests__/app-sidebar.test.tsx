import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { SidebarProvider } from "@chatbotx.io/ui/components/ui/sidebar"
import type { ComponentProps, ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { mockUsePathname } = vi.hoisted(() => ({ mockUsePathname: vi.fn() }))

vi.mock("next/navigation", () => ({
  usePathname: mockUsePathname,
  useParams: () => ({ workspaceId: "ws-1" }),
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
vi.mock("@/components/sidebar-section-menu", () => ({
  SidebarSectionMenu: ({ children }: { children: ReactNode }) => children,
}))

const { AppSidebar } = await import("@/components/app-sidebar")

const PERMISSIONS: WorkspaceMemberPermissions = {
  superAdmin: true,
  analytics: false,
  flows: false,
  contacts: false,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
  triggers: false,
  webhooks: false,
  conversions: false,
  ads: false,
}

describe("AppSidebar", () => {
  let container: HTMLDivElement
  let root: Root

  const renderSidebar = (path: string, scheduledForDeletion = false) => {
    mockUsePathname.mockReturnValue(`/space/ws-1/${path}`)
    act(() => {
      root.render(
        <SidebarProvider>
          <AppSidebar
            adsNetworksWithConnection={new Set()}
            allWorkspaces={[]}
            callHistoryNavVisible={false}
            hiddenFeatures={new Set()}
            permissions={PERMISSIONS}
            quota={{} as ComponentProps<typeof AppSidebar>["quota"]}
            scheduledForDeletion={scheduledForDeletion}
            workspaceId="ws-1"
          />
        </SidebarProvider>,
      )
    })
  }

  const linkTo = (section: string) =>
    container.querySelector(`a[href="/space/ws-1/${section}"]`)

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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

  test.each([
    "inbound-webhooks",
    "inbound-webhooks/5",
    "inbound-webhooks/5/analytics",
  ])("keeps Webhooks highlighted on %s", (path) => {
    renderSidebar(path)

    expect(linkTo("webhooks")?.getAttribute("aria-current")).toBe("page")
    expect(container.querySelectorAll('a[aria-current="page"]')).toHaveLength(1)
  })

  test("still disables the items of a workspace scheduled for deletion", () => {
    renderSidebar("inbound-webhooks", true)

    expect(linkTo("webhooks")).toBeNull()
    expect(container.textContent).toContain("webhooks.title")
    expect(linkTo("settings/general")).not.toBeNull()
  })
})

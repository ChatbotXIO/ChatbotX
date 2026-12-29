import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"
import { PortalSideNav } from "../src/components/portal/portal-side-nav"

vi.mock("@chatbotx.io/ui/components/portal/nav-main", () => ({
  NavMain: ({ label }: { label: string }) => <nav>{label}</nav>,
}))
vi.mock("@chatbotx.io/ui/components/portal/pricing-nav-item", () => ({
  PortalPricingNavItem: () => null,
}))
vi.mock("@chatbotx.io/ui/components/ui/sidebar", () => {
  const Slot = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return {
    Sidebar: Slot,
    SidebarContent: Slot,
    SidebarFooter: Slot,
    SidebarHeader: Slot,
  }
})

const render = (platformItems: { title: string; url: string }[]) =>
  renderToStaticMarkup(
    <PortalSideNav
      footer={null}
      header={null}
      platformItems={platformItems.map((item) => ({
        ...item,
        icon: () => null,
      }))}
      platformLabel="Platform"
      saasItems={[]}
      saasLabel="SaaS"
    />,
  )

describe("PortalSideNav platform group", () => {
  test("renders when it has items", () => {
    expect(render([{ title: "Channels", url: "/c" }])).toContain("Platform")
  })

  test("is left out when it has no items", () => {
    expect(render([])).not.toContain("Platform")
  })
})

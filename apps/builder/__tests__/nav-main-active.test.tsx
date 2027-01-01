import { SidebarProvider } from "@chatbotx.io/ui/components/ui/sidebar"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/space/w1/inbox/42",
}))

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: ComponentProps<"a">) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const { NavMain } = await import("@/components/nav-main")

describe("NavMain active item", () => {
  let container: HTMLDivElement
  let root: Root

  const currentLinks = () =>
    Array.from(container.querySelectorAll("a[aria-current='page']")).map(
      (anchor) => anchor.textContent,
    )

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

  test("an explicit isActive decides over the url prefix", () => {
    act(() => {
      root.render(
        <SidebarProvider>
          <NavMain
            items={[
              { title: "Prefix", url: "/space/w1/inbox" },
              { isActive: false, title: "Off", url: "/space/w1/inbox" },
              { isActive: true, title: "On", url: "/space/w1/flows" },
            ]}
          />
        </SidebarProvider>,
      )
    })

    expect(currentLinks()).toEqual(["Prefix", "On"])
  })
})

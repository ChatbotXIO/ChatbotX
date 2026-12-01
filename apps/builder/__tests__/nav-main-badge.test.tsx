import { SidebarProvider } from "@chatbotx.io/ui/components/ui/sidebar"
import type { ComponentProps } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/space/w1/inbox",
}))

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: ComponentProps<"a">) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const { NavMain, navItemTooltip } = await import("@/components/nav-main")

describe("NavMain badge", () => {
  let container: HTMLDivElement
  let root: Root

  const linkText = (label: string) =>
    Array.from(container.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.startsWith(label),
    )?.textContent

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

  test("shows the tag after the title of the item that has one only", () => {
    act(() => {
      root.render(
        <SidebarProvider>
          <NavMain
            items={[
              { title: "Inbox", url: "/space/w1/inbox" },
              { badge: "Beta", title: "Posts", url: "/space/w1/posts" },
            ]}
          />
        </SidebarProvider>,
      )
    })

    expect(linkText("Posts")).toBe("PostsBeta")
    expect(linkText("Inbox")).toBe("Inbox")
  })

  test("the collapsed rail's tooltip carries the tag the rail hides", () => {
    expect(navItemTooltip({ badge: "Beta", title: "Posts" })).toBe(
      "Posts (Beta)",
    )
    expect(navItemTooltip({ title: "Inbox" })).toBe("Inbox")
  })

  test("keeps the tag on a disabled item", () => {
    act(() => {
      root.render(
        <SidebarProvider>
          <NavMain
            items={[
              {
                badge: "Beta",
                disabled: true,
                title: "Posts",
                url: "/space/w1/posts",
              },
            ]}
          />
        </SidebarProvider>,
      )
    })

    expect(container.querySelector("a")).toBeNull()
    expect(container.textContent).toContain("PostsBeta")
  })
})

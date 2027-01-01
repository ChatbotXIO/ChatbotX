// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const route = vi.hoisted(() => ({
  pathname: "/space/1/fb-comments",
  pendingLink: null as string | null,
}))

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  notFound: () => {
    throw new Error("notFound")
  },
}))

vi.mock("next/link", async () => {
  const { createContext, useContext } = await import("react")
  const LinkHref = createContext("")
  return {
    default: ({ children, href, ...rest }: ComponentProps<"a">) => (
      <LinkHref.Provider value={href ?? ""}>
        <a href={href} {...rest}>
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

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "1",
}))

vi.mock("@/features/folders/provider/folder-store-context", () => ({
  FolderStoreProvider: ({ children }: { children: ReactNode }) => children,
}))

const { CommentsTabs } = await import(
  "@/features/automation/components/comments-tabs"
)
const layouts = {
  "(has-folder)/fb-comments": await import(
    "../src/app/space/[workspaceId]/(has-folder)/fb-comments/layout"
  ),
  "(has-folder)/ig-comments": await import(
    "../src/app/space/[workspaceId]/(has-folder)/ig-comments/layout"
  ),
  "fb-comments": await import(
    "../src/app/space/[workspaceId]/fb-comments/layout"
  ),
  "ig-comments": await import(
    "../src/app/space/[workspaceId]/ig-comments/layout"
  ),
  "threads-comments": await import(
    "../src/app/space/[workspaceId]/threads-comments/layout"
  ),
  "tiktok-comments": await import(
    "../src/app/space/[workspaceId]/tiktok-comments/layout"
  ),
}

describe("Comments channel tabs", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (node: ReactNode) => {
    act(() => {
      root.render(node)
    })
  }
  const anchors = () => Array.from(container.querySelectorAll("a"))
  const activeTabs = () =>
    anchors()
      .filter((anchor) => anchor.className.includes("border-neutral-700"))
      .map((anchor) => anchor.getAttribute("href"))

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    route.pathname = "/space/1/fb-comments"
    route.pendingLink = null
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  test("links every channel in order, labelled by its name", () => {
    render(<CommentsTabs />)

    expect(
      anchors().map((anchor) => [
        anchor.textContent,
        anchor.getAttribute("href"),
      ]),
    ).toEqual([
      ["fields.facebook.label", "/space/1/fb-comments"],
      ["fields.instagram.label", "/space/1/ig-comments"],
      ["fields.threads.label", "/space/1/threads-comments"],
      ["fields.tiktok.label", "/space/1/tiktok-comments"],
    ])
  })

  test.each([
    ["fb-comments", "fb-comments"],
    ["ig-comments", "ig-comments"],
    ["threads-comments", "threads-comments"],
    ["tiktok-comments", "tiktok-comments"],
    ["fb-comments/create", "fb-comments"],
    ["ig-comments/9", "ig-comments"],
    ["tiktok-comments/9/analytics", "tiktok-comments"],
  ])("marks %s as the %s tab", (path, tab) => {
    route.pathname = `/space/1/${path}`

    render(<CommentsTabs />)

    expect(activeTabs()).toEqual([`/space/1/${tab}`])
  })

  test.each([
    ["fb-comments/create", true],
    ["fb-comments/12", true],
    ["fb-comments/12/analytics", true],
    // Re-clicking the open tab keeps the URL, so nothing is covered.
    ["fb-comments", false],
  ])("on %s, loading the active tab shows a skeleton: %s", (path, shown) => {
    route.pathname = `/space/1/${path}`
    route.pendingLink = "/space/1/fb-comments"

    render(<CommentsTabs />)

    expect(container.querySelector('[role="status"]') !== null).toBe(shown)
  })

  test.each(
    Object.entries(layouts),
  )("the %s layout puts the strip before its page", async (_name, layout) => {
    const element = await layout.default({
      children: <div data-testid="page" />,
      params: Promise.resolve({ workspaceId: "1" }),
    })

    render(element)

    expect(anchors()).toHaveLength(4)
    expect(container.lastElementChild?.getAttribute("data-testid")).toBe("page")
  })
})

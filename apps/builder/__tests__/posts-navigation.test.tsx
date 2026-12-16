// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({ pathname: "/space/ws-1/posts" }))

vi.mock("next/navigation", () => ({ usePathname: () => h.pathname }))
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: ReactNode
    href: string
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const { PostsTabs } = await import(
  "../src/features/channel-posts/components/posts-tabs"
)
const { PostsHeader } = await import(
  "../src/features/channel-posts/components/posts-header"
)
const { PostsSectionShell } = await import(
  "../src/features/channel-posts/components/posts-section-shell"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const W = "ws-1"
const OVERSIZED = /\bw-full\b|\bh-1[0-9]\b|\bmin-h-1/
const BASE = `/space/${W}/posts`
let container: HTMLDivElement
let root: Root

const render = async (node: ReactNode) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {node}
      </NextIntlClientProvider>,
    )
  })
}
const links = () => Array.from(document.body.querySelectorAll("a"))
const hrefs = () => links().map((a) => a.getAttribute("href"))
const byLabel = (label: string) =>
  document.body.querySelector(`[aria-label="${label}"]`) as HTMLElement
const byText = (text: string) =>
  Array.from(document.body.querySelectorAll("a, button, [role=menuitem]")).find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLElement | undefined

beforeEach(() => {
  h.pathname = BASE
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe("PostsTabs", () => {
  test("shows Posts, Plan, Performance and Settings, and no New post button", async () => {
    await render(<PostsTabs workspaceId={W} />)

    expect(hrefs()).toEqual([
      BASE,
      `${BASE}/calendar`,
      `${BASE}/plan`,
      `${BASE}/analytics`,
      `${BASE}/connect`,
    ])
    expect(links().map((a) => a.textContent)).toEqual([
      "Posts",
      "Calendar",
      "Plan",
      "Performance",
      "Settings",
    ])
    expect(container.textContent).toContain("Performance")
    expect(container.textContent).not.toContain("New post")
  })

  test("Calendar is the current tab on the calendar", async () => {
    h.pathname = `${BASE}/calendar`
    await render(<PostsTabs workspaceId={W} />)

    const current = links().filter(
      (a) => a.getAttribute("aria-current") === "page",
    )
    expect(current.map((a) => a.textContent)).toEqual(["Calendar"])
  })

  test.each([
    BASE,
    `${BASE}/pending`,
    `${BASE}/create`,
    `${BASE}/55/edit`,
  ])("Posts is the current tab on %s", async (pathname) => {
    h.pathname = pathname
    await render(<PostsTabs workspaceId={W} />)

    const current = links().filter(
      (a) => a.getAttribute("aria-current") === "page",
    )
    expect(current.map((a) => a.getAttribute("href"))).toEqual([BASE])
  })

  test("Performance is the current tab on analytics", async () => {
    h.pathname = `${BASE}/analytics`
    await render(<PostsTabs workspaceId={W} />)

    const current = links().filter(
      (a) => a.getAttribute("aria-current") === "page",
    )
    expect(current.map((a) => a.getAttribute("href"))).toEqual([
      `${BASE}/analytics`,
    ])
  })

  test.each([
    "plan",
    "ai-series",
  ])("Plan is the current tab on /%s", async (segment) => {
    h.pathname = `${BASE}/${segment}`
    await render(<PostsTabs workspaceId={W} />)

    const current = links().filter(
      (a) => a.getAttribute("aria-current") === "page",
    )
    expect(current.map((a) => a.textContent)).toEqual(["Plan"])
  })

  test.each([
    "connect",
    "accounts",
    "ai-profile",
    "ai-in-use",
    "feeds",
  ])("Settings is the current tab on /%s", async (segment) => {
    h.pathname = `${BASE}/${segment}`
    await render(<PostsTabs workspaceId={W} />)

    const current = links().filter(
      (a) => a.getAttribute("aria-current") === "page",
    )
    expect(current.map((a) => a.textContent)).toEqual(["Settings"])
  })
})

describe("PostsHeader", () => {
  test("shows the title and one primary Create post link of normal size", async () => {
    await render(<PostsHeader readOnly={false} title="Posts" workspaceId={W} />)

    expect(container.querySelector("h1")?.textContent).toBe("Posts")
    const create = byText("Create post") as HTMLAnchorElement
    expect(create.getAttribute("href")).toBe(`${BASE}/create`)
    expect(create.className).not.toMatch(OVERSIZED)
  })

  test("the header is the title and Create post only: calendar, planning and settings are tabs", async () => {
    await render(<PostsHeader readOnly={false} title="Posts" workspaceId={W} />)

    expect(byLabel("Settings")).toBeNull()
    expect(byText("Plan")).toBeUndefined()
    expect(document.querySelector("[aria-haspopup]")).toBeNull()
    expect(hrefs()).toEqual([`${BASE}/create`])
  })

  test("read-only disables Create post and a tooltip on its wrapper says why", async () => {
    await render(<PostsHeader readOnly title="Posts" workspaceId={W} />)

    const create = byText("Create post") as HTMLButtonElement
    expect(create.tagName).toBe("BUTTON")
    expect(create.disabled).toBe(true)
    expect(create.hasAttribute("title")).toBe(false)
    expect(hrefs()).not.toContain(`${BASE}/create`)
    const wrapper = create.parentElement as HTMLElement
    expect(wrapper.getAttribute("tabindex")).toBe("0")
    await act(() => {
      wrapper.focus()
    })
    expect(document.body.textContent).toContain(
      "The plan or trial of this workspace has expired, so posts cannot be created.",
    )
  })
})

describe("PostsSectionShell", () => {
  const shell = () => (
    <PostsSectionShell workspaceId={W}>
      <p data-page>page</p>
    </PostsSectionShell>
  )
  const menu = (tab = "Settings") =>
    Array.from(
      document.querySelectorAll(`nav[aria-label="${tab}"] a`),
    ) as HTMLAnchorElement[]

  test("a page outside settings shows as is, with no settings menu", async () => {
    h.pathname = `${BASE}/analytics`
    await render(shell())

    expect(document.querySelector("[data-page]")).not.toBeNull()
    expect(menu()).toHaveLength(0)
  })

  test("a settings page sits beside the sections, in order, as plain links", async () => {
    h.pathname = `${BASE}/feeds`
    await render(shell())

    expect(document.querySelector("[data-page]")).not.toBeNull()
    expect(menu().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Connected pages", `${BASE}/connect`],
      ["What AI understands about your page", `${BASE}/ai-profile`],
      ["AI settings", `${BASE}/ai-in-use`],
      ["Auto-post sources (RSS)", `${BASE}/feeds`],
    ])
    expect(document.querySelector("[role=menu], select")).toBeNull()
    expect(
      menu()
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent),
    ).toEqual(["Auto-post sources (RSS)"])
  })

  test("the old accounts URL marks Connected pages", async () => {
    h.pathname = `${BASE}/accounts`
    await render(shell())

    expect(
      menu()
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent),
    ).toEqual(["Connected pages"])
  })

  test("a planning page sits beside the plan and the recurring series", async () => {
    h.pathname = `${BASE}/ai-series`
    await render(shell())

    expect(
      menu("Plan").map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Content plan", `${BASE}/plan`],
      ["Recurring AI posts", `${BASE}/ai-series`],
    ])
    expect(
      menu("Plan")
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent),
    ).toEqual(["Recurring AI posts"])
  })
})

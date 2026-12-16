// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  duplicate: vi.fn(),
  posts: [] as unknown[],
  remove: vi.fn(),
  retry: vi.fn(),
}))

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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("@/lib/orpc/query", () => {
  const mutation = (run: (input: unknown) => unknown) => ({
    mutationOptions: (options: object) => ({
      ...options,
      mutationFn: (input: unknown) => run(input),
    }),
  })
  return {
    orpc: {
      socialPostsAPIs: {
        privateDeleteSocialPostAPI: mutation((input) => h.remove(input)),
        privateDuplicateSocialPostAPI: mutation((input) => h.duplicate(input)),
        privateRetrySocialPostTargetAPI: mutation((input) => h.retry(input)),
      },
    },
  }
})
vi.mock("@/features/social-posts/hooks/use-calendar-posts", () => ({
  useComposedPosts: () => ({
    hasMore: false,
    isError: false,
    isLoading: false,
    posts: h.posts,
  }),
}))
vi.mock("@/features/social-accounts/components/provider-avatar", () => ({
  ProviderAvatar: () => <i data-avatar />,
}))

const { ComposedPostsTable } = await import(
  "../src/features/social-posts/components/composed-posts-table"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const W = "ws-1"
let container: HTMLDivElement
let root: Root

const target = (status: string) => ({
  destination: { avatar: null, name: "Page A" },
  id: "t1",
  provider: "facebook",
  status,
})
const post = (overrides: Record<string, unknown> = {}) => ({
  approvalState: null,
  id: "p1",
  media: [{ kind: "image", url: "https://cdn.test/a.jpg" }],
  scheduledAt: null,
  status: "draft",
  targets: [target("pending")],
  text: "Three ways to taste coffee",
  ...overrides,
})

const mount = async (posts: unknown[]) => {
  h.posts = posts
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <ComposedPostsTable
            bucket="drafts"
            narrowing={{}}
            readOnly={false}
            workspaceId={W}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}
const card = () => container.querySelector("[data-card]") as HTMLElement
const primary = () => card().querySelector("a[data-action]") as HTMLElement
const openMenu = async () => {
  await act(() => {
    ;(
      card().querySelector("[aria-label='More actions']") as HTMLElement
    ).click()
  })
}
const menuItem = (label: string) =>
  Array.from(document.body.querySelectorAll("[role=menuitem]")).find(
    (item) => item.textContent === label,
  ) as HTMLElement | undefined
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("a composed post on a phone", () => {
  test("is a card with the thumbnail, two lines of text, pages and status, one primary action and a menu", async () => {
    await mount([post()])

    expect(card().className).toContain("md:hidden")
    expect(card().querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.test/a.jpg",
    )
    const text = card().querySelector("a[title]") as HTMLElement
    expect(text.className).toContain("line-clamp-2")
    expect(card().querySelectorAll("[data-avatar]")).toHaveLength(1)
    expect(card().textContent).toContain("Draft")
    expect(card().querySelectorAll("a[data-action]")).toHaveLength(1)
    expect(primary().getAttribute("href")).toBe(`/space/${W}/posts/p1/edit`)
    expect(
      card().querySelector("[aria-label='More actions']")?.className,
    ).toContain("size-8")
  })

  test("the table row is hidden below md so the post is not shown twice", async () => {
    await mount([post()])

    const row = container.querySelector("[data-row]") as HTMLElement
    expect(row.className).toContain("max-md:hidden")
  })

  test.each([
    ["a draft", {}, "Continue"],
    ["a draft waiting for approval", { approvalState: "pending" }, "Approve"],
    [
      "a failed post",
      { status: "failed", targets: [target("failed")] },
      "See the error",
    ],
    [
      "a scheduled post",
      { status: "scheduled", targets: [target("pending")] },
      "View",
    ],
    [
      "a published post",
      { status: "published", targets: [target("published")] },
      "View",
    ],
  ])("%s has the primary action %s", async (_name, overrides, label) => {
    await mount([post(overrides)])

    expect(primary().textContent).toBe(label)
    expect(card().textContent).not.toContain("Edit")
  })

  test("the menu has Duplicate and Delete for a draft, and Retry only when a page failed", async () => {
    await mount([post()])
    await openMenu()
    expect(menuItem("Duplicate")).toBeDefined()
    expect(menuItem("Delete")).toBeDefined()
    expect(menuItem("Retry")).toBeUndefined()
  })

  test("a published post has no Delete in the menu", async () => {
    await mount([post({ status: "published", targets: [target("published")] })])
    await openMenu()

    expect(menuItem("Duplicate")).toBeDefined()
    expect(menuItem("Delete")).toBeUndefined()
  })

  test("Duplicate reaches the existing duplicate handler", async () => {
    h.duplicate.mockResolvedValue({ id: "p2" })
    await mount([post()])
    await openMenu()
    await act(() => menuItem("Duplicate")?.click())
    await flush()

    expect(h.duplicate).toHaveBeenCalledWith({ id: "p1", workspaceId: W })
  })

  test("Retry reaches the existing retry handler for the failed page", async () => {
    h.retry.mockResolvedValue({})
    await mount([post({ status: "failed", targets: [target("failed")] })])
    await openMenu()
    await act(() => menuItem("Retry")?.click())
    await flush()

    expect(h.retry).toHaveBeenCalledWith({
      id: "p1",
      targetId: "t1",
      workspaceId: W,
    })
  })

  test("Delete opens the existing confirm dialog, and confirming deletes", async () => {
    h.remove.mockResolvedValue({})
    await mount([post()])
    await openMenu()
    await act(() => menuItem("Delete")?.click())

    expect(document.body.textContent).toContain(
      messages.posts.composed.deleteTitle,
    )
    const confirm = Array.from(
      document.body.querySelectorAll("[role=alertdialog] button"),
    ).find((button) => button.textContent === "Delete") as HTMLElement
    await act(() => confirm.click())
    await flush()

    expect(h.remove).toHaveBeenCalledWith({ id: "p1", workspaceId: W })
  })
})

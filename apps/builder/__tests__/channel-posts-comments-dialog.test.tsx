// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

// jsdom has no `CSS.escape`; the dialog uses it to find a comment by its id.
if (typeof CSS === "undefined" || typeof CSS.escape !== "function") {
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    value: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
  })
}

import type { PostComment } from "../src/features/channel-posts/components/comment-bubble"
import type { ManagedPost } from "../src/features/channel-posts/components/post-row"

type CommentsPage = { items: PostComment[]; nextCursor?: { id: string } }

const query = vi.hoisted(() => ({
  fetchNextPage: vi.fn(),
  hasNextPage: false,
  isFetchingNextPage: false,
  pages: [] as unknown[],
}))

vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: (options: { enabled: boolean }) =>
    options.enabled
      ? {
          data: { pages: query.pages },
          fetchNextPage: query.fetchNextPage,
          hasNextPage: query.hasNextPage,
          isError: false,
          isFetchingNextPage: query.isFetchingNextPage,
          isPending: false,
          isSuccess: true,
          refetch: vi.fn(),
        }
      : { data: undefined, isPending: true },
  useMutation: () => ({ mutate: vi.fn() }),
  useQueryClient: () => ({}),
}))
vi.mock("@/lib/orpc/query", () => {
  const api = {
    infiniteOptions: (options: unknown) => options,
    key: () => ["key"],
    mutationOptions: () => ({}),
  }
  return {
    orpc: {
      channelPostManagementAPIs: {
        privateDeleteChannelPostCommentAPI: api,
        privateLikeChannelPostCommentAPI: api,
        privateListChannelPostCommentsAPI: api,
        privateListManagedChannelPostsAPI: api,
        privateMergeChannelPostCommentsAPI: api,
      },
    },
  }
})

const { PostCommentsDialog } = await import(
  "../src/features/channel-posts/components/post-comments-dialog"
)

const comment = (
  id: string,
  overrides: Partial<PostComment> = {},
): PostComment => ({
  author: { avatar: null, id: "k1", name: "An", phoneNumber: null, tags: [] },
  commentId: `c-${id}`,
  createdAt: new Date("2026-11-22T10:00:00.000Z"),
  hidden: false,
  id,
  liked: false,
  page: null,
  parentCommentId: null,
  postId: "p1",
  sender: "contact",
  text: `text ${id}`,
  ...overrides,
})

const post = {
  caption: "Post",
  channel: "messenger",
  id: "p1",
  inboxName: "Inbox",
  permalink: null,
} as unknown as ManagedPost

const ROW_HEIGHT = 40

describe("PostCommentsDialog", () => {
  let container: HTMLDivElement
  let root: Root
  const scrollTops = new WeakMap<Element, number>()

  const render = () =>
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <PostCommentsDialog
            canViewPhones
            onOpenChange={vi.fn()}
            posts={[post]}
            readOnly={false}
            workspaceId="ws-1"
          />
        </NextIntlClientProvider>,
      )
    })
  const scroller = () =>
    document.body.querySelector<HTMLElement>(".overflow-y-auto") as HTMLElement
  const rows = () =>
    Array.from(document.body.querySelectorAll<HTMLElement>("[data-comment-id]"))

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    query.hasNextPage = false
    query.isFetchingNextPage = false
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get() {
        return scrollTops.get(this) ?? 0
      },
      set(value: number) {
        scrollTops.set(this, value)
      },
    })
    // jsdom has no layout: every comment row is one fixed-height line in DOM order.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const index = this.hasAttribute("data-comment-id")
          ? rows().indexOf(this)
          : 0
        const top = this.hasAttribute("data-comment-id")
          ? index * ROW_HEIGHT - (scrollTops.get(scroller()) ?? 0)
          : 0
        return {
          bottom: top + ROW_HEIGHT,
          height: ROW_HEIGHT,
          left: 0,
          right: 0,
          top,
          width: 0,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }
      },
    )
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  test("shows replies in a nested list under their parent, labelled with the parent's author", () => {
    query.pages = [
      {
        items: [
          comment("r2", { parentCommentId: "r1" }),
          comment("r1", {
            page: { avatar: null, name: "Shop" },
            parentCommentId: "a",
            sender: "page",
          }),
          comment("a"),
        ],
      } satisfies CommentsPage,
    ]
    render()

    const roots = document.body.querySelectorAll("[role=dialog] ol > li")
    const nested = document.body.querySelector("[role=dialog] ol ol")
    expect(nested?.getAttribute("aria-label")).toBe("Replies to An")
    expect(
      nested?.parentElement
        ?.querySelector("[data-comment-id]")
        ?.getAttribute("data-comment-id"),
    ).toBe("a")
    expect(
      Array.from(nested?.querySelectorAll("[data-comment-id]") ?? []).map(
        (row) => row.getAttribute("data-comment-id"),
      ),
    ).toEqual(["r1", "r2"])
    expect(nested?.className).toContain("ms-10")
    expect(nested?.className).toContain("ps-3")
    expect(roots.length).toBeGreaterThan(0)
    expect(document.body.querySelector("ol ol ol")).toBeNull()
  })

  test("keeps the comment being read in place when an older page moves an orphan under its parent", () => {
    query.hasNextPage = true
    query.pages = [
      { items: [comment("b"), comment("r", { parentCommentId: "a" })] },
    ]
    render()
    expect(rows().map((row) => row.dataset.commentId)).toEqual(["r", "b"])

    const view = scroller()
    // The reader sits on `r` (top of the list).
    const loadOlder = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("Load older"))
    act(() => loadOlder?.click())
    expect(query.fetchNextPage).toHaveBeenCalledTimes(1)

    query.isFetchingNextPage = true
    render()
    query.isFetchingNextPage = false
    query.pages = [
      { items: [comment("b"), comment("r", { parentCommentId: "a" })] },
      { items: [comment("a")] },
    ]
    render()

    expect(rows().map((row) => row.dataset.commentId)).toEqual(["a", "r", "b"])
    // `r` moved one row down (the parent was added above it): the offset follows.
    expect(scrollTops.get(view)).toBe(ROW_HEIGHT)
  })
})

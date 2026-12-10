// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, type ReactNode, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  awaiting: {
    count: 0,
    hasMore: false,
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  } as Record<string, unknown>,
  channelRows: [] as { id: string }[],
  counts: {
    data: undefined as Record<string, number> | undefined,
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  } as Record<string, unknown>,
  destinations: {
    data: undefined as unknown,
    isPending: false,
  },
  inbox: {
    inboxes: [{ channel: "messenger", id: "i1" }] as unknown[],
    status: "success",
  },
  redirect: vi.fn(),
  updates: [] as { history?: string; show?: string | null }[],
}))

const ZERO = {
  all: 0,
  drafts: 0,
  needsAttention: 0,
  published: 0,
  scheduled: 0,
}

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
vi.mock("next/navigation", () => ({ redirect: h.redirect }))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxListState: () => h.inbox,
}))
vi.mock("@/features/social-posts/hooks/use-calendar-posts", () => ({
  usePostCounts: () => h.counts,
}))
vi.mock("@/features/social-posts/hooks/use-publish-destinations", () => ({
  usePublishDestinations: () => ({
    ...h.destinations,
    isSuccess: !h.destinations.isPending,
  }),
}))
vi.mock("@/features/social-posts-ai/hooks/use-approval", () => ({
  useAwaitingTotal: () => h.awaiting,
}))
vi.mock("@/features/social-posts/components/composed-posts-table", () => ({
  ComposedPostsTable: ({ bucket }: { bucket: string }) => (
    <div data-bucket={bucket} data-composed />
  ),
}))
vi.mock("@/features/social-posts-ai/components/pending-approval-list", () => ({
  PendingApprovalList: () => <div data-pending-list />,
}))
vi.mock(
  "@/features/social-posts-ai/components/awaiting-approval-banner",
  () => ({
    AwaitingApprovalBanner: () => <div data-banner />,
  }),
)
vi.mock("@/features/social-posts-ai/components/ai-in-use-sheet", () => ({
  AiInUseSheet: () => null,
}))
vi.mock("@/features/channel-posts/components/post-filters", () => ({
  PostFilters: () => null,
}))
vi.mock("@/features/channel-posts/components/merge-posts-dialog", () => ({
  MergePostsDialog: () => null,
}))
vi.mock("@/features/channel-posts/components/post-detail-sheet", () => ({
  PostDetailSheet: () => null,
}))
vi.mock("@/features/channel-posts/components/post-comments-dialog", () => ({
  PostCommentsDialog: () => null,
}))
vi.mock("@/features/channel-posts/components/sync-failure-notice", () => ({
  SyncFailureNotice: () => null,
}))
vi.mock("@/features/channel-posts/components/post-row", () => ({
  POST_GRID: "",
  POST_TABLE_MIN_WIDTH: "",
  PostRow: () => <div data-channel-row />,
}))
vi.mock("@/features/channel-posts/hooks/use-channel-comment-export", () => ({
  useChannelCommentExport: () => ({}),
}))
vi.mock("@/features/channel-posts/hooks/use-export-filtered-comments", () => ({
  useExportFilteredComments: () => ({
    canExport: true,
    isExporting: false,
    run: vi.fn(),
    runRows: vi.fn(),
  }),
}))
vi.mock(
  "@/features/channel-posts/hooks/use-refresh-visible-post-metrics",
  () => ({ useRefreshVisiblePostMetrics: () => undefined }),
)
vi.mock("@/features/channel-posts/hooks/use-refresh-when-sync-settles", () => ({
  useRefreshWhenSyncSettles: () => undefined,
}))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {
      privateGetChannelPostSyncStatusAPI: {
        key: () => ["sync"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => ({ items: [] }),
          queryKey: ["sync", input],
        }),
      },
      privateListManagedChannelPostsAPI: {
        infiniteOptions: ({
          input,
          ...rest
        }: {
          input: (cursor: undefined) => unknown
        }) => ({
          ...rest,
          queryFn: () => ({ items: h.channelRows, nextCursor: null }),
          queryKey: ["channel-posts", input(undefined)],
        }),
        key: () => ["channel-posts"],
      },
      privateStartChannelPostSyncAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
    },
  },
}))

const { default: PendingApprovalPage } = await import(
  "../src/app/space/[workspaceId]/posts/pending/page"
)
const { PostsView } = await import(
  "../src/features/channel-posts/components/posts-view"
)
const { POSTS_SHOW_OPTIONS } = await import(
  "../src/features/channel-posts/lib/posts-show"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const W = "123"
const BASE = `/space/${W}/posts`
let container: HTMLDivElement
let root: Root

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
let bump: () => void = () => undefined
const Harness = ({ readOnly }: { readOnly: boolean }) => {
  const [, setTick] = useState(0)
  bump = () => setTick((tick) => tick + 1)
  return <PostsView canViewPhones readOnly={readOnly} workspaceId={W} />
}
const rerender = async () => {
  await act(() => bump())
  await flush()
}
const render = async (search = "", readOnly = false) => {
  const client = makeQueryClient()
  await act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <NuqsTestingAdapter
            onUrlUpdate={(update) =>
              h.updates.push({
                history: update.options.history,
                show: update.searchParams.get("show"),
              })
            }
            searchParams={search}
          >
            <Harness readOnly={readOnly} />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const tabs = () =>
  Array.from(
    container.querySelectorAll('[aria-label="Show"] button'),
  ) as HTMLElement[]
const selectedTab = () =>
  tabs().find((tab) => tab.getAttribute("aria-pressed") === "true")?.textContent
const hrefs = () =>
  Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"))

beforeEach(() => {
  h.awaiting = {
    count: 0,
    hasMore: false,
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  }
  h.updates = []
  h.channelRows = []
  h.counts = {
    data: { ...ZERO },
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  }
  h.destinations = {
    data: { items: [{ destinations: [{ id: "d1", state: "ready" }] }] },
    isPending: false,
  }
  h.inbox = { inboxes: [{ channel: "messenger", id: "i1" }], status: "success" }
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("POSTS_SHOW_OPTIONS", () => {
  test("the tabs run Post list, Waiting, Needs attention, Drafts, Scheduled, Published", () => {
    expect([...POSTS_SHOW_OPTIONS]).toEqual([
      "channels",
      "awaiting",
      "needsAttention",
      "drafts",
      "scheduled",
      "published",
    ])
  })
})

describe("the status tabs of the Posts page", () => {
  test("with no ?show the post list opens, even with posts waiting and drafts", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts.data = { ...ZERO, drafts: 5 }
    await render()

    expect(selectedTab()).toContain("Post list")
    expect(container.querySelector("[data-pending-list]")).toBeNull()
    expect(container.querySelector("[data-composed]")).toBeNull()
  })

  test("with every count at zero and a channel post, Published is not forced over the page's own posts", async () => {
    h.channelRows = [{ id: "c1" }]
    await render()

    expect(selectedTab()).toContain("Post list")
    expect(container.querySelector("[data-channel-row]")).not.toBeNull()
  })

  test("an explicit ?show always wins over the default", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts.data = { ...ZERO, drafts: 5 }
    await render("?show=drafts")

    expect(selectedTab()).toContain("Drafts")
    expect(
      container.querySelector("[data-composed]")?.getAttribute("data-bucket"),
    ).toBe("drafts")
    expect(container.querySelector("[data-pending-list]")).toBeNull()
  })

  test("a reload on ?show=awaiting opens the waiting list, even with nothing waiting", async () => {
    await render("?show=awaiting")

    expect(selectedTab()).toContain("Waiting for approval")
    expect(container.querySelector("[data-pending-list]")).not.toBeNull()
  })

  test("while the counts load only a skeleton shows: no tab, no list", async () => {
    h.counts = {
      data: undefined,
      isError: false,
      isPending: true,
      refetch: vi.fn(),
    }
    await render()

    expect(container.querySelector("[aria-busy]")).not.toBeNull()
    expect(tabs()).toHaveLength(0)
    expect(container.querySelector("[data-pending-list]")).toBeNull()
    expect(container.querySelector("[data-composed]")).toBeNull()
    expect(container.querySelector("[data-banner]")).toBeNull()
  })

  test("while the waiting list loads only a skeleton shows too", async () => {
    h.awaiting = {
      count: 0,
      hasMore: false,
      isError: false,
      isPending: true,
      refetch: vi.fn(),
    }
    await render()

    expect(container.querySelector("[aria-busy]")).not.toBeNull()
    expect(tabs()).toHaveLength(0)
  })

  test("a tab with a zero count is hidden, except the post list and Published", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts.data = { ...ZERO, drafts: 5 }
    await render()

    expect(tabs().map((tab) => tab.textContent)).toEqual([
      "Post list",
      "Waiting for approval2",
      "Drafts5",
      "Published0",
    ])
  })

  test("the open tab stays even when its count is zero", async () => {
    h.counts.data = { ...ZERO, drafts: 1 }
    await render("?show=scheduled")

    expect(tabs().map((tab) => tab.textContent?.replace(/\d/g, ""))).toContain(
      "Scheduled",
    )
  })

  test("the waiting count reads n+ when the list has another page", async () => {
    h.awaiting = {
      count: 30,
      hasMore: true,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(
      tabs().find((tab) => tab.textContent?.startsWith("Waiting"))?.textContent,
    ).toBe("Waiting for approval30+")
  })

  test("the page no longer carries the prompt box or the three loose links", async () => {
    h.counts.data = { ...ZERO, drafts: 1 }
    await render()

    expect(container.querySelector("textarea")).toBeNull()
    for (const loose of [
      `${BASE}/ai-profile`,
      `${BASE}/plan`,
      `${BASE}/ai-series`,
    ]) {
      expect(hrefs()).not.toContain(loose)
    }
  })
})

describe("the alerts", () => {
  test("shows the approval banner and a failed-posts alert, each only when there is something", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts.data = { ...ZERO, drafts: 5, needsAttention: 3 }
    await render("?show=drafts")

    expect(container.querySelector("[data-banner]")).not.toBeNull()
    expect(container.textContent).toContain("3 posts need attention")
    const view = Array.from(container.querySelectorAll("a")).find(
      (a) => a.textContent === "View",
    )
    expect(view?.getAttribute("href")).toBe(`${BASE}?show=needsAttention`)
  })

  test("no failed alert at zero, and none on the Needs attention tab itself", async () => {
    h.counts.data = { ...ZERO, drafts: 5 }
    await render("?show=drafts")
    expect(container.textContent).not.toContain("need attention")

    await act(() => root.unmount())
    root = createRoot(container)
    h.counts.data = { ...ZERO, needsAttention: 3 }
    await render("?show=needsAttention")
    expect(container.textContent).not.toContain("need attention")
  })

  test("the approval banner is hidden on the waiting tab, which already lists them", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    await render("?show=awaiting")

    expect(container.querySelector("[data-banner]")).toBeNull()
  })

  test("on the default post list the approval banner shows what is waiting", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(selectedTab()).toContain("Post list")
    expect(container.querySelector("[data-banner]")).not.toBeNull()
  })
})

describe("the empty states", () => {
  test("with no page connected it shows one card and no tabs or list", async () => {
    h.destinations = { data: { items: [] }, isPending: false }
    h.inbox = { inboxes: [], status: "success" }
    await render()

    expect(container.textContent).toContain("Connect a page to start posting")
    const connect = Array.from(container.querySelectorAll("a")).find(
      (a) => a.textContent === "Connect a page",
    )
    expect(connect?.getAttribute("href")).toBe(`${BASE}/connect`)
    expect(tabs()).toHaveLength(0)
    expect(container.querySelector("[data-composed]")).toBeNull()
  })

  test("with pages and no post anywhere it says so and offers Create post", async () => {
    await render()

    expect(container.textContent).toContain("No posts yet")
    expect(tabs()).toHaveLength(0)
    const create = Array.from(container.querySelectorAll("a")).filter(
      (a) => a.textContent === "Create post",
    )
    expect(create.length).toBeGreaterThan(0)
  })

  test("it does not flash while the pages or the channel posts load", async () => {
    h.destinations = { data: undefined, isPending: true }
    await render()

    expect(container.textContent).not.toContain("No posts yet")
    expect(container.textContent).not.toContain("Connect a page to start")
    expect(container.querySelector("[aria-busy]")).not.toBeNull()
  })

  test("a search that matches nothing is not the empty workspace", async () => {
    await render("?search=coffee")

    expect(container.textContent).not.toContain("No posts yet")
  })
})

describe("the old waiting-list URL", () => {
  test("/posts/pending redirects to the Waiting tab", async () => {
    await PendingApprovalPage({
      params: Promise.resolve({ workspaceId: "11640681410281472" }),
    })

    expect(h.redirect).toHaveBeenCalledWith(
      "/space/11640681410281472/posts?show=awaiting",
    )
  })
})

describe("when the counts cannot be read", () => {
  test("a failed counts read shows the load error with a retry, not an empty page", async () => {
    h.counts = {
      data: undefined,
      isError: true,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(container.textContent).toContain(messages.messages.errorLoadingData)
    expect(container.textContent).not.toContain("No posts yet")
    expect(tabs()).toHaveLength(0)
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === messages.composer.retry,
    )
    await act(() => retry?.click())
    expect(
      (h.counts.refetch as ReturnType<typeof vi.fn>).mock.calls,
    ).toHaveLength(1)
  })

  test("a background refetch error with cached counts keeps the page, no error state", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts = {
      data: { ...ZERO, drafts: 5 },
      isError: true,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(container.textContent).not.toContain(
      messages.messages.errorLoadingData,
    )
    expect(selectedTab()).toContain("Post list")
  })

  test("a failed waiting-list read does too", async () => {
    h.awaiting = {
      count: 0,
      hasMore: false,
      isError: true,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(container.textContent).toContain(messages.messages.errorLoadingData)
    expect(container.textContent).not.toContain("No posts yet")
  })
})

describe("the default tab is decided once", () => {
  test("it is written to the URL with replace, so Back skips it", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    await render()

    expect(h.updates.at(-1)).toEqual({ history: "replace", show: "channels" })
  })

  test("a later count change (a realtime refetch) does not move the open tab", async () => {
    h.awaiting = {
      count: 2,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    h.counts.data = { ...ZERO, drafts: 5 }
    await render()
    expect(selectedTab()).toContain("Post list")

    h.awaiting = {
      count: 0,
      hasMore: false,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    }
    await rerender()

    expect(selectedTab()).toContain("Post list")
  })
})

describe("read-only and sizes", () => {
  test("a read-only workspace with pages and no posts gets a disabled Create post, not Connect a page", async () => {
    await render("", true)

    expect(container.textContent).toContain("No posts yet")
    const create = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Create post",
    )
    expect(create?.disabled).toBe(true)
    expect(
      Array.from(container.querySelectorAll("a")).some(
        (a) => a.textContent === "Connect a page",
      ),
    ).toBe(false)
  })

  test("the more-actions button is as tall as the small buttons", async () => {
    h.counts.data = { ...ZERO, drafts: 1 }
    await render()

    const more = container.querySelector('[aria-label="More actions"]')
    expect(more?.className).toContain("size-8")
  })
})

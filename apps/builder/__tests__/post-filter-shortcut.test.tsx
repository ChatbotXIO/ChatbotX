// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { InboxUrlFilters } from "../src/features/conversations/lib/conversation-filter-url"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { listPostsMock, setUrlFilters, toastError } = vi.hoisted(() => ({
  listPostsMock: vi.fn(),
  setUrlFilters: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    channelPostManagementAPIs: {
      privateListManagedChannelPostsAPI: listPostsMock,
    },
  },
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn() } }))
vi.mock("sonner", () => ({ toast: { error: toastError } }))
vi.mock("@/features/conversations/hooks/use-conversation-filter-url", () => ({
  useCanFilterByContactInfo: () => false,
  useHasStore: () => true,
  useConversationFilterUrl: () => [{}, setUrlFilters],
}))

const { PostFilterShortcut } = await import(
  "../src/features/conversations/components/post-filter-shortcut"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  vi.clearAllMocks()
})

const render = (
  conversation: Parameters<typeof PostFilterShortcut>[0]["conversation"],
) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <PostFilterShortcut conversation={conversation} workspaceId="ws-1" />,
    ),
  )
  return container.querySelector("button")
}

const thread = {
  sourceId: "post-9",
  contactInboxes: [{ inboxId: "inbox-1" }],
}

describe("PostFilterShortcut", () => {
  test("is an icon-only button named by the filter label", () => {
    const button = render(thread)
    expect(button?.getAttribute("aria-label")).toBe(
      "inboxFilters.postShortcut.label",
    )
    expect(button?.textContent).toBe("")
  })

  test("applies the looked-up post through the functional setter", async () => {
    listPostsMock.mockResolvedValue({
      items: [
        { id: "other", externalPostId: "post-9", inboxId: "inbox-2" },
        { id: "p-1", externalPostId: "post-9", inboxId: "inbox-1" },
      ],
    })
    const button = render(thread)

    await act(async () => button?.click())

    expect(listPostsMock).toHaveBeenCalledWith(
      expect.objectContaining({ inboxIds: ["inbox-1"], search: "post-9" }),
    )
    const update = setUrlFilters.mock.calls[0]?.[0] as (
      current: InboxUrlFilters,
    ) => InboxUrlFilters
    expect(update({} as InboxUrlFilters)).toMatchObject({
      postIds: ["p-1"],
      kind: "comment",
    })
  })

  test("says so when the post is not in the post list", async () => {
    listPostsMock.mockResolvedValue({ items: [] })
    const button = render(thread)

    await act(async () => button?.click())

    expect(toastError).toHaveBeenCalledWith(
      "inboxFilters.postShortcut.notFound",
    )
    expect(setUrlFilters).not.toHaveBeenCalled()
  })

  test("renders nothing for a thread without an inbox or a post id", () => {
    expect(render({ sourceId: "post-9", contactInboxes: [] })).toBeNull()
    act(() => root?.unmount())
    container?.remove()
    expect(
      render({ sourceId: null, contactInboxes: [{ inboxId: "i" }] }),
    ).toBeNull()
  })
})

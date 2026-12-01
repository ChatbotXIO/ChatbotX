// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  type ManagedPost,
  PostRow,
} from "@/features/channel-posts/components/post-row"

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "date" }),
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/features/channel-posts/hooks/use-managed-post-actions", () => ({
  useManagedPostActions: () => ({}),
}))

vi.mock("@/features/channel-posts/components/post-topic-picker", () => ({
  PostTopicBadges: () => null,
  PostTopicPicker: () => null,
}))

let root: Root | undefined
let container: HTMLDivElement | undefined

const post = (metricsKnown: ManagedPost["metricsKnown"]): ManagedPost =>
  ({
    authorExternalId: null,
    authorName: null,
    caption: "Hello",
    channel: "threads",
    commentsCount: 4,
    externalPostId: "ext-1",
    id: "1",
    inboxName: "Shop",
    metricsKnown,
    phoneCommentsCount: 0,
    reactionsCount: 0,
    sharesCount: 0,
    topics: [],
  }) as unknown as ManagedPost

const render = (value: ManagedPost) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <PostRow
        canViewPhones
        onOpenComments={vi.fn()}
        onOpenDetail={vi.fn()}
        onOpenDownload={vi.fn()}
        pageAvatar={null}
        post={value}
        readOnly
        workspaceId="1"
      />,
    )
  })
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
})

describe("PostRow counts", () => {
  test("a count the channel never reported shows a dash and a screen-reader label, not 0", () => {
    const view = render(
      post({ comments: true, reactions: false, shares: false, views: false }),
    )

    const text = view.textContent ?? ""
    expect(text).toContain("4posts.counts.comments")
    expect(text).toContain("—posts.counts.reactions: posts.counts.unknown")
    expect(text).toContain("—posts.counts.shares: posts.counts.unknown")
  })

  test("a reported zero stays 0", () => {
    const view = render(
      post({ comments: true, reactions: true, shares: true, views: true }),
    )

    expect(view.textContent).toContain("0posts.counts.reactions")
    expect(view.textContent).not.toContain("—")
  })
})

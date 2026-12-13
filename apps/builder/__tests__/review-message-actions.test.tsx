// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { buildMessageLink } = vi.hoisted(() => ({
  buildMessageLink: vi.fn(() => "https://example.test/message"),
}))
vi.mock("@chatbotx.io/business/utils", () => ({ buildMessageLink }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

const REVIEW_INBOX = "inbox-review"
const reviewInbox = { inboxId: REVIEW_INBOX, channel: "messenger" }
const otherInbox = { inboxId: "inbox-other", channel: "telegram" }

const storeState = {
  activeConversationId: "conv-1",
  conversations: [] as unknown[],
}
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}))

const { MessageActions } = await import(
  "@/features/messages/components/message-actions"
)

describe("MessageActions: the channel of the message link", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    buildMessageLink.mockClear()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderFor = (conversation: Record<string, unknown>) => {
    storeState.conversations = [{ id: "conv-1", ...conversation }]
    act(() =>
      root.render(
        <MessageActions
          message={
            {
              id: "m-1",
              sourceId: "comment-1",
              messageType: "incoming",
              type: "comment",
              deletedAt: null,
              attributes: null,
            } as never
          }
        />,
      ),
    )
  }

  test("a review thread builds the link for the review's own inbox, not the contact's first one", () => {
    renderFor({
      sourceId: "review:review-1",
      review: { inboxId: REVIEW_INBOX },
      contactInboxes: [otherInbox, reviewInbox],
    })

    expect(buildMessageLink).toHaveBeenCalledWith("messenger", "comment-1")
  })

  test("every other thread keeps the first contact inbox", () => {
    renderFor({
      sourceId: "post-9",
      review: null,
      contactInboxes: [otherInbox, reviewInbox],
    })

    expect(buildMessageLink).toHaveBeenCalledWith("telegram", "comment-1")
  })
})

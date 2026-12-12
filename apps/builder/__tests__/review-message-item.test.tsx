// @vitest-environment jsdom

import type { TenantSettings } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MessageItem } from "@/features/messages/components/message-item"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"
import { TenantProvider } from "@/features/tenant/tenant-settings-provider"

vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", options).format(value),
  }),
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
vi.mock("@/features/messages/components/whatsapp-call-card", () => ({
  WhatsappCallCard: () => null,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

const reviewThread = vi.hoisted(() => ({
  id: "conv-1",
  sourceId: "review:review-1",
  contact: { fullName: "Ada" },
  contactInboxes: [
    { inboxId: "inbox-1", channel: "messenger", inbox: { name: "Acme Page" } },
  ],
  review: {
    inboxId: "inbox-1",
    recommendation: "positive",
    reviewerName: "Ada Lovelace",
    isReviewerThread: true,
  },
}))
vi.mock("@/features/chat/store/chat-store-provider", () => {
  const state = {
    activeConversationId: "conv-1",
    conversations: [reviewThread],
  }
  return {
    useChatStore: (selector: (s: typeof state) => unknown) => selector(state),
  }
})

let container: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  document.body.innerHTML = ""
  container = null
  root = null
})

const message = (
  overrides: Partial<MessageResourceWithRelations> = {},
): MessageResourceWithRelations =>
  ({
    id: "m-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    messageType: "incoming",
    type: "comment",
    text: "Lovely staff",
    sourceId: "comment-1",
    deletedAt: null,
    attributes: null,
    contentAttributes: null,
    attachments: [],
    ...overrides,
  }) as unknown as MessageResourceWithRelations

const handlers = () => ({
  onChangeHide: vi.fn(),
  onChangeLike: vi.fn(),
  onDelete: vi.fn(),
  onEdit: vi.fn(),
  onPrivateReply: vi.fn(),
  onReply: vi.fn(),
  // The inbox decides this per channel and kind: a review thread has no private reply.
  canPrivateReply: () => false,
})

const render = (ui: React.ReactElement) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <TenantProvider
        settings={{ name: "Acme Chat" } as unknown as TenantSettings}
      >
        {ui}
      </TenantProvider>,
    )
  })
  return container
}

const buttons = (view: HTMLElement) =>
  Array.from(view.querySelectorAll("button"))

/** The icon of a lucide button: its class names the glyph. */
const hasIcon = (button: HTMLElement, name: string) =>
  button.querySelector(`svg.lucide-${name}`) !== null

const click = (element: Element) =>
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })

describe("a review thread's messages", () => {
  test("the review message offers Reply only: no like, no menu, and its verdict leads the bubble", () => {
    const callbacks = handlers()
    const view = render(
      <MessageItem
        isReviewRoot
        message={message({ sourceId: "page_1_review_1" })}
        {...callbacks}
      />,
    )

    const present = buttons(view)
    expect(present).toHaveLength(1)
    expect(hasIcon(present[0], "reply")).toBe(true)
    expect(view.textContent).toContain(
      'reviews.recommends {"name":"Ada Lovelace","page":"Acme Page"}',
    )
    expect(view.textContent).toContain("Lovely staff")

    click(present[0])
    expect(callbacks.onReply).toHaveBeenCalledWith({
      commentId: "page_1_review_1",
      text: "Lovely staff",
    })
    expect(callbacks.onPrivateReply).not.toHaveBeenCalled()
  })

  test("a review with no text still shows its verdict, not a missing-media notice", () => {
    const view = render(
      <MessageItem
        isReviewRoot
        message={message({ sourceId: "page_1_review_1", text: null })}
        {...handlers()}
      />,
    )
    expect(view.textContent).toContain("reviews.recommends")
    expect(view.textContent).not.toContain("commentMediaUnavailable")
  })

  test("a customer's comment under a review offers Reply, like and the menu, and no private reply", () => {
    const callbacks = handlers()
    const view = render(<MessageItem message={message()} {...callbacks} />)

    const present = buttons(view)
    expect(present.map((button) => hasIcon(button, "thumbs-up"))).toContain(
      true,
    )
    expect(present.map((button) => hasIcon(button, "reply"))).toContain(true)
    expect(present.map((button) => hasIcon(button, "lock"))).not.toContain(true)

    click(present.find((button) => hasIcon(button, "thumbs-up")) as HTMLElement)
    expect(callbacks.onChangeLike).toHaveBeenCalledTimes(1)
    expect(callbacks.onChangeHide).not.toHaveBeenCalled()
  })

  test("the menu of a customer's comment hides it, and deleting asks to confirm first", () => {
    const callbacks = handlers()
    const view = render(<MessageItem message={message()} {...callbacks} />)

    const menuTrigger = buttons(view).find((button) =>
      hasIcon(button, "ellipsis-vertical"),
    ) as HTMLElement
    click(menuTrigger)

    const hide = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "messages.changeHideState",
    ) as HTMLElement
    click(hide)
    expect(callbacks.onChangeHide).toHaveBeenCalledTimes(1)
    expect(callbacks.onDelete).not.toHaveBeenCalled()

    click(menuTrigger)
    const remove = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.delete",
    ) as HTMLElement
    click(remove)
    // The AlertDialog is open and nothing was deleted yet.
    expect(document.body.textContent).toContain(
      "messages.deleteCommentConfirmation",
    )
    expect(callbacks.onDelete).not.toHaveBeenCalled()

    const confirm = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.confirm",
    ) as HTMLElement
    click(confirm)
    expect(callbacks.onDelete).toHaveBeenCalledTimes(1)
  })

  test("our own reply offers edit and delete but no like or hide", () => {
    const callbacks = handlers()
    const view = render(
      <MessageItem
        message={message({ messageType: "outgoing", sourceId: "reply-1" })}
        {...callbacks}
      />,
    )
    const present = buttons(view)
    expect(present.map((button) => hasIcon(button, "thumbs-up"))).not.toContain(
      true,
    )

    click(
      present.find((button) =>
        hasIcon(button, "ellipsis-vertical"),
      ) as HTMLElement,
    )
    const labels = Array.from(document.querySelectorAll("button")).map(
      (button) => button.textContent,
    )
    expect(labels).toContain("actions.edit")
    expect(labels).toContain("actions.delete")
    expect(labels).not.toContain("messages.changeHideState")
  })

  test("a failed reply to the review itself says Facebook may not take it, with the tenant's product name", () => {
    const view = render(
      <MessageItem
        isFailedReviewRootReply
        message={message({
          messageType: "outgoing",
          sourceId: null,
          sendError: "(#10) denied",
        })}
        {...handlers()}
      />,
    )
    const notice = view.querySelector('[role="status"]')
    expect(notice?.textContent).toBe(
      'reviews.rootReplyFailed {"brand":"Acme Chat"}',
    )
  })

  test("an ordinary failed reply carries no such note", () => {
    const view = render(
      <MessageItem
        message={message({
          messageType: "outgoing",
          sourceId: null,
          sendError: "(#10) denied",
        })}
        {...handlers()}
      />,
    )
    expect(view.querySelector('[role="status"]')).toBeNull()
  })
})

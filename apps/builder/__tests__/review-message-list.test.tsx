// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MessageList } from "@/features/messages/message-list"

type ListMessage = {
  id: string
  createdAt: Date
  messageType: "incoming" | "outgoing"
  type: "comment"
  sourceId: string | null
  parentId: string | null
  sendError: string | null
  deletedAt: Date | null
  attributes: { liked?: boolean; hidden?: boolean } | null
}

type ItemProps = {
  message: ListMessage
  isReviewRoot?: boolean
  isFailedReviewRootReply?: boolean
  canPrivateReply?: (message: ListMessage) => boolean
  textFormatting?: unknown
  onChangeLike: () => void
  onChangeHide: () => void
  onDelete: () => void
}

const { executeByAction, itemProps } = vi.hoisted(() => ({
  executeByAction: {
    change: vi.fn(),
    delete: vi.fn(),
    edit: vi.fn(),
  },
  itemProps: [] as unknown[],
}))

const REVIEW = {
  id: "review-1",
  providerReviewKey: "page_1_review_1",
  recommendation: "positive",
  inboxId: "inbox-1",
  inboxConnected: true,
  deletedAt: null,
}

const at = new Date("2026-12-01T00:00:00Z")
const message = (overrides: Partial<ListMessage>): ListMessage => ({
  id: "m",
  createdAt: at,
  messageType: "incoming",
  type: "comment",
  sourceId: null,
  parentId: null,
  sendError: null,
  deletedAt: null,
  attributes: null,
  ...overrides,
})

const chatStoreState = {
  activeConversationId: "conv-1" as string | null,
  conversations: [
    {
      id: "conv-1",
      sourceId: "review:review-1",
      review: REVIEW,
      contactInboxes: [{ inboxId: "inbox-1", channel: "messenger" }],
    },
  ],
  hasNextMessagePage: false,
  isLoadMoreMessage: false,
  lastPrependedCount: 0,
  loadInitialMessages: vi.fn(),
  loadMoreMessages: vi.fn(),
  markMessagesDeleted: vi.fn(),
  markMessagesRestored: vi.fn(),
  messages: [] as ListMessage[],
  prependSeq: 0,
  setReplyToMessage: vi.fn(),
  updateMessageAttributes: vi.fn(),
  updateMessageText: vi.fn(),
}

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))
vi.mock("@/features/translation/hooks/use-translation-settings", () => ({
  useTranslationSettings: () => ({ data: undefined }),
  useInvalidateTranslation: () => vi.fn(),
}))
vi.mock("@/features/translation/actions/preview-text.action", () => ({
  previewTranslationAction: vi.fn(),
}))
vi.mock(
  "@/features/translation/actions/update-conversation-state.action",
  () => ({ updateConversationTranslationStateAction: vi.fn() }),
)
vi.mock("@/features/translation/actions/request-messages.action", () => ({
  requestTranslationsAction: vi.fn(),
}))
// The mocked actions bind to a name, and `useAction` returns that action's spy:
// the like and hide callbacks reach the real handlers of the list, and only the
// server action behind them is replaced (Playwright never clicks them).
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: keyof typeof executeByAction) => ({
    execute: executeByAction[action],
  }),
}))
vi.mock("@/features/messages/actions/change-message-attributes.action", () => ({
  changeMessageAttributesAction: { bind: () => "change" },
}))
vi.mock("@/features/messages/actions/delete-message.action", () => ({
  deleteMessageAction: { bind: () => "delete" },
}))
vi.mock("@/features/messages/actions/edit-message.action", () => ({
  editMessageAction: { bind: () => "edit" },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "workspace-1" }))
vi.mock("@/features/conversations/hooks/use-conversation-participants", () => ({
  useConversationParticipants: () => ({ data: undefined }),
}))
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: <T,>(selector: (state: typeof chatStoreState) => T) =>
    selector(chatStoreState),
}))
vi.mock("@/features/conversations/components/conversation-info", () => ({
  ConversationInfo: () => null,
}))
vi.mock("@/features/messages/components/resend-message-button", () => ({
  ResendMessageButton: () => null,
}))
vi.mock("@/features/messages/components/message-item", () => ({
  MessageItem: (props: unknown) => {
    itemProps.push(props)
    return null
  },
}))
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: ListMessage[]
    itemContent: (index: number, message: ListMessage) => ReactNode
  }) => (
    <div>
      {data.map((item, index) => (
        <div key={item.id}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}))

const propsOf = (id: string): ItemProps => {
  const found = [...(itemProps as ItemProps[])]
    .reverse()
    .find((props) => props.message.id === id)
  if (!found) {
    throw new Error(`message ${id} was not rendered`)
  }
  return found
}

describe("MessageList on a review thread", () => {
  let container: HTMLDivElement
  let root: Root

  const root_ = message({ id: "root", sourceId: "page_1_review_1" })
  const comment = message({
    id: "comment",
    sourceId: "comment-1",
    attributes: { liked: false, hidden: false },
  })
  const failedRootReply = message({
    id: "failed-root-reply",
    messageType: "outgoing",
    parentId: "root",
    sendError: "(#10) denied",
  })
  const failedCommentReply = message({
    id: "failed-comment-reply",
    messageType: "outgoing",
    parentId: "comment",
    sendError: "(#10) denied",
  })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    itemProps.length = 0
    for (const execute of Object.values(executeByAction)) {
      execute.mockReset()
    }
    chatStoreState.messages = [
      root_,
      comment,
      failedRootReply,
      failedCommentReply,
    ]
    act(() => root.render(<MessageList />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("only the review message is the root, and only a failed reply to it carries the note", () => {
    expect(propsOf("root").isReviewRoot).toBe(true)
    expect(propsOf("comment").isReviewRoot).toBe(false)
    expect(propsOf("failed-root-reply").isFailedReviewRootReply).toBe(true)
    expect(propsOf("failed-comment-reply").isFailedReviewRootReply).toBe(false)
    expect(propsOf("comment").isFailedReviewRootReply).toBe(false)
  })

  test("a comment under a review is never offered a private reply", () => {
    expect(propsOf("comment").canPrivateReply?.(comment)).toBe(false)
  })

  test("a review thread reads its channel from the review's own inbox, not the contact's first one", () => {
    const [thread] = chatStoreState.conversations
    const text = message({ id: "text" })
    const formattingOf = (
      contactInboxes: { inboxId: string; channel: string }[],
    ) => {
      chatStoreState.conversations = [{ ...thread, contactInboxes }]
      chatStoreState.messages = [{ ...text, type: "text" } as never]
      itemProps.length = 0
      act(() => root.render(<MessageList />))
      return propsOf("text").textFormatting
    }
    const reviewInbox = { inboxId: "inbox-1", channel: "messenger" }
    const otherInbox = { inboxId: "inbox-other", channel: "telegram" }

    try {
      const alone = formattingOf([reviewInbox])
      expect(formattingOf([otherInbox, reviewInbox])).toEqual(alone)
      expect(formattingOf([otherInbox])).not.toEqual(alone)
    } finally {
      chatStoreState.conversations = [thread]
    }
  })

  test("liking a comment runs the like action on that message", () => {
    act(() => propsOf("comment").onChangeLike())

    expect(executeByAction.change).toHaveBeenCalledWith({
      messageId: "comment",
      createdAt: at,
      liked: true,
    })
  })

  test("hiding a comment runs the hide action, and unhiding a hidden one reverses it", () => {
    act(() => propsOf("comment").onChangeHide())
    expect(executeByAction.change).toHaveBeenLastCalledWith({
      messageId: "comment",
      createdAt: at,
      hidden: true,
    })

    chatStoreState.messages = [
      { ...comment, attributes: { liked: false, hidden: true } },
    ]
    act(() => root.render(<MessageList />))
    act(() => propsOf("comment").onChangeHide())
    expect(executeByAction.change).toHaveBeenLastCalledWith({
      messageId: "comment",
      createdAt: at,
      hidden: false,
    })
  })

  test("deleting a comment marks it deleted at once and asks the server", () => {
    act(() => propsOf("comment").onDelete())

    expect(chatStoreState.markMessagesDeleted).toHaveBeenCalledWith(["comment"])
    expect(executeByAction.delete).toHaveBeenCalledWith({
      id: "comment",
      createdAt: at,
    })
  })
})

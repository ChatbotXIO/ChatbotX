// @vitest-environment jsdom

import { act, type ReactNode, type Ref, useImperativeHandle } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MessageList } from "@/features/messages/message-list"

const { virtuosoPropsRef } = vi.hoisted(() => ({
  virtuosoPropsRef: {
    current: null as {
      firstItemIndex: number
      startReached: () => void
    } | null,
  },
}))

const loadInitialMessagesMock = vi.fn()
const loadMoreMessagesMock = vi.fn()

const target = {
  workspaceId: "workspace-1",
  conversationId: "conversation-1",
  messageId: "m1",
  nonce: 4,
}
const chatStoreState = {
  evidenceTarget: null as typeof target | null,
  messagesConversationId: "conversation-1",
  finishEvidence: vi.fn(() => true),
  activeConversationId: "conversation-1" as string | null,
  conversations: [
    {
      id: "conversation-1",
      contactInboxes: [],
    },
    {
      id: "conversation-2",
      contactInboxes: [],
    },
  ],
  hasNextMessagePage: false,
  isLoadMoreMessage: false,
  lastPrependedCount: 0,
  loadInitialMessages: loadInitialMessagesMock,
  loadMoreMessages: loadMoreMessagesMock,
  markMessagesDeleted: vi.fn(),
  markMessagesRestored: vi.fn(),
  messages: [] as { id: string; messageType: string }[],
  prependSeq: 0,
  setReplyToMessage: vi.fn(),
  updateMessageAttributes: vi.fn(),
  updateMessageText: vi.fn(),
}

const scrollToIndex = vi.fn()
type VirtuosoMockProps = {
  ref: Ref<{ scrollToIndex: typeof scrollToIndex }>
  components: {
    Footer: () => ReactNode
    Header: () => ReactNode
    List: ({ children }: { children: ReactNode }) => ReactNode
  }
  data: { id: string; messageType: string }[]
  firstItemIndex: number
  itemContent: (
    index: number,
    message: { id: string; messageType: string },
  ) => ReactNode
  startReached: () => void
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
  () => ({
    updateConversationTranslationStateAction: vi.fn(),
  }),
)
vi.mock("@/features/translation/actions/request-messages.action", () => ({
  requestTranslationsAction: vi.fn(),
}))

vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn() }),
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "workspace-1",
}))

// The participants query and the session only feed the avatar marker; the
// marker itself is covered by `find-latest-message-id-by-author.test.ts`.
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

vi.mock("@/features/messages/actions/change-message-attributes.action", () => ({
  changeMessageAttributesAction: vi.fn(),
}))

vi.mock("@/features/messages/actions/delete-message.action", () => ({
  deleteMessageAction: vi.fn(),
}))

vi.mock("@/features/messages/actions/edit-message.action", () => ({
  editMessageAction: vi.fn(),
}))

vi.mock("@/features/conversations/components/conversation-info", () => ({
  ConversationInfo: () => null,
}))

vi.mock("@/features/messages/components/resend-message-button", () => ({
  ResendMessageButton: () => null,
}))
vi.mock("@/features/messages/components/message-item", () => ({
  MessageItem: () => null,
}))

vi.mock("@/features/messages/lib/private-reply", () => ({
  canPrivateReplyToComment: () => false,
}))

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    ref,
    components: { Footer, Header, List },
    data,
    firstItemIndex,
    itemContent,
    startReached,
  }: VirtuosoMockProps) => {
    useImperativeHandle(ref, () => ({ scrollToIndex }))
    virtuosoPropsRef.current = { firstItemIndex, startReached }
    return (
      <div data-first-item-index={firstItemIndex} data-testid="message-list">
        <Header />
        <List>
          {data.map((message, index) => (
            <div key={message.id}>{itemContent(index, message)}</div>
          ))}
        </List>
        <Footer />
      </div>
    )
  },
}))

describe("MessageList", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    chatStoreState.evidenceTarget = null
    chatStoreState.finishEvidence.mockClear()
    chatStoreState.activeConversationId = "conversation-1"
    chatStoreState.hasNextMessagePage = false
    chatStoreState.isLoadMoreMessage = false
    chatStoreState.lastPrependedCount = 0
    chatStoreState.messages = []
    chatStoreState.prependSeq = 0
    virtuosoPropsRef.current = null
    loadInitialMessagesMock.mockReset()
    loadMoreMessagesMock.mockReset()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = () => {
    act(() => {
      root.render(<MessageList />)
    })
  }

  test("scrolls to the local index of evidence after prepending messages", () => {
    chatStoreState.messages = [{ id: "m2", messageType: "incoming" }]
    render()
    chatStoreState.lastPrependedCount = 2
    chatStoreState.prependSeq++
    chatStoreState.messages = [
      { id: "m0", messageType: "incoming" },
      { id: "m1", messageType: "incoming" },
      ...chatStoreState.messages,
    ]
    chatStoreState.evidenceTarget = target
    render()
    expect(scrollToIndex).toHaveBeenCalledWith({
      index: 1,
      align: "center",
      behavior: "smooth",
    })
  })
  test("stops looking for evidence after twenty older pages", () => {
    chatStoreState.evidenceTarget = target
    chatStoreState.hasNextMessagePage = true
    loadMoreMessagesMock.mockResolvedValue(undefined)
    for (let i = 0; i <= 20; i++) {
      chatStoreState.messages = [{ id: `other-${i}`, messageType: "incoming" }]
      render()
    }
    expect(loadMoreMessagesMock).toHaveBeenCalledTimes(20)
    expect(chatStoreState.finishEvidence).toHaveBeenCalledWith(target.nonce)
  })
  test("ends evidence navigation on exhaustion and ignores other conversations", () => {
    chatStoreState.evidenceTarget = { ...target, conversationId: "foreign" }
    render()
    expect(chatStoreState.finishEvidence).not.toHaveBeenCalled()
    chatStoreState.evidenceTarget = target
    render()
    expect(chatStoreState.finishEvidence).toHaveBeenCalledWith(4)
    expect(loadMoreMessagesMock).not.toHaveBeenCalled()
  })
  test("uses the initial loader for a seeded active conversation", async () => {
    render()

    await vi.waitFor(() => {
      expect(loadInitialMessagesMock).toHaveBeenCalledWith("workspace-1", 20)
    })
    expect(loadMoreMessagesMock).not.toHaveBeenCalled()
  })

  test("uses the initial loader again after switching conversations", async () => {
    render()

    await vi.waitFor(() => {
      expect(loadInitialMessagesMock).toHaveBeenCalledTimes(1)
    })

    chatStoreState.activeConversationId = "conversation-2"
    render()

    await vi.waitFor(() => {
      expect(loadInitialMessagesMock).toHaveBeenCalledTimes(2)
    })
    expect(loadInitialMessagesMock).toHaveBeenLastCalledWith("workspace-1", 20)
    expect(loadMoreMessagesMock).not.toHaveBeenCalled()
  })

  test("shifts the list index by only the prepended count when realtime also appends", () => {
    const olderMessage = {
      id: "message-0",
      messageType: "incoming",
    }
    const existingMessage = {
      id: "message-1",
      messageType: "incoming",
    }
    const incomingMessage = {
      id: "message-2",
      messageType: "incoming",
    }
    chatStoreState.hasNextMessagePage = true
    chatStoreState.messages = [existingMessage]

    render()

    const startReached = virtuosoPropsRef.current?.startReached
    expect(startReached).toBeDefined()
    act(() => {
      startReached?.()
    })
    expect(loadMoreMessagesMock).toHaveBeenCalledWith("workspace-1", 20)

    chatStoreState.lastPrependedCount = 1
    chatStoreState.messages = [olderMessage, existingMessage, incomingMessage]
    chatStoreState.prependSeq = 1
    render()

    expect(
      container
        .querySelector("[data-testid='message-list']")
        ?.getAttribute("data-first-item-index"),
    ).toBe("99999")
  })

  test("measures message spacing inside virtuoso items", () => {
    chatStoreState.messages = [{ id: "message-1", messageType: "incoming" }]

    render()

    const list = container.querySelector(".virtuoso-item-list")
    expect(list?.className).toBe("virtuoso-item-list flex flex-col")
    expect(
      list?.firstElementChild?.firstElementChild?.classList.contains("pb-1.5"),
    ).toBe(true)
    expect(container.querySelector(".h-3")).not.toBeNull()
  })
})

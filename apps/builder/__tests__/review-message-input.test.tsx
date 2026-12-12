import type { TenantSettings } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { TenantProvider } from "@/features/tenant/tenant-settings-provider"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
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
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isExecuting: false }),
}))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: () => {
    const form = useForm({ defaultValues: { text: "", files: [] } })
    return {
      form,
      handleSubmitWithAction: vi.fn(),
      resetFormAndAction: vi.fn(),
    }
  },
}))
vi.mock("@/features/conversations/actions/disable-bot.action", () => ({
  disableBotAction: { bind: () => "disable-bot" },
}))
vi.mock(
  "@/features/conversations/actions/disable-bot-after-member-reply.action",
  () => ({
    disableBotAfterMemberReplyAction: { bind: () => "disable-bot-after-reply" },
  }),
)
vi.mock("@/features/conversations/hooks/use-thread-control-action", () => ({
  useThreadControlAction: () => ({
    execute: vi.fn(),
    executeAsync: vi.fn(),
    isExecuting: false,
    pendingAction: undefined,
    isNotEscalation: false,
  }),
}))
vi.mock("@/features/messages/actions/create-message.action", () => ({
  createMessageAction: { bind: () => "create-message" },
}))
// Exposes the inbox the composer hands the tools: the review's own, not the first.
vi.mock("@/features/messages/components/input-menu", () => ({
  InputMenu: ({
    contactInbox,
    sourceId,
  }: {
    contactInbox?: { channel: string; inboxId: string }
    sourceId?: string | null
  }) => (
    <div
      data-channel={contactInbox?.channel}
      data-inbox-id={contactInbox?.inboxId}
      data-source-id={sourceId}
      data-testid="input-menu"
    />
  ),
  SendFlowDialogTrigger: ({ children }: { children?: unknown }) => children,
}))
vi.mock(
  "@/features/meta-conversions/components/manual-capi-signal-popover",
  () => ({ ManualCapiSignalPopover: () => null }),
)
vi.mock("@/features/messages/components/composer-tag-grid", () => ({
  ComposerTagGrid: () => <div data-testid="tag-grid" />,
}))
vi.mock("@/features/messages/components/file-upload", () => ({
  FileUploadPreview: () => null,
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children?: React.ReactNode }) =>
    children,
}))
vi.mock("@/features/saved-replies/quick-replies-popover", () => ({
  QuickRepliesPopover: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="quick-replies">{children}</div>
  ),
}))
vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: ({ channel }: { channel: string }) => (
    <span data-testid="inbox-icon">{channel}</span>
  ),
}))

const REVIEW_INBOX = "inbox-review"

const longAgo = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30)

const review = (overrides: Record<string, unknown> = {}) => ({
  id: "review-1",
  inboxId: REVIEW_INBOX,
  inboxConnected: true,
  deletedAt: null,
  ...overrides,
})

// A contact on two inboxes: a WhatsApp one whose window closed a month ago,
// listed first, and the Messenger inbox of the review.
const contactInboxes = [
  {
    id: "ci-other",
    inboxId: "inbox-other",
    channel: "whatsapp",
    lastIncomingMessageAt: longAgo,
    threadControlState: null,
    threadOwnerRole: null,
    threadControlUpdatedAt: null,
  },
  {
    id: "ci-review",
    inboxId: REVIEW_INBOX,
    channel: "messenger",
    lastIncomingMessageAt: new Date(),
    threadControlState: null,
    threadOwnerRole: null,
    threadControlUpdatedAt: null,
  },
]

const reviewThread = (overrides: Record<string, unknown> = {}) => ({
  id: "conv-review",
  workspaceId: "ws-1",
  contact: { id: "contact-1", blockedAt: null },
  sourceId: "review:review-1",
  review: review(),
  contactInboxes,
  ...overrides,
})

const storeState = {
  appendMessage: vi.fn(),
  updateConversationViaMessage: vi.fn(),
  updateConversation: vi.fn(),
  setReplyToMessage: vi.fn(),
  replyToMessage: null,
  isPrivateReply: false,
  messages: [],
  markMessageFailed: vi.fn(),
  markMessagesDeleted: vi.fn(),
  sendQueues: {},
  updateSendQueue: vi.fn(),
  activeConversationId: "conv-review",
  conversations: [reviewThread()] as unknown[],
}
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}))

const { MessageInput } = await import(
  "@/features/messages/components/message-input"
)

describe("MessageInput on a review thread", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (conversation: unknown) => {
    storeState.conversations = [conversation]
    act(() =>
      root.render(
        <TenantProvider
          settings={{ name: "Acme Chat" } as unknown as TenantSettings}
        >
          <MessageInput />
        </TenantProvider>,
      ),
    )
  }

  const notice = () => container.querySelector('[role="status"]')?.textContent

  test("reads its channel, window and tools from the review's own inbox, not from the contact's first one", () => {
    render(reviewThread())

    // The first inbox (WhatsApp, window closed a month ago) would have closed the composer.
    expect(container.querySelector("textarea")).not.toBeNull()
    expect(container.textContent).not.toContain(
      "messages.messagingWindowClosed",
    )
    expect(
      container.querySelector('[data-testid="inbox-icon"]')?.textContent,
    ).toBe("messenger")
    const menu = container.querySelector('[data-testid="input-menu"]')
    expect(menu?.getAttribute("data-inbox-id")).toBe(REVIEW_INBOX)
    expect(menu?.getAttribute("data-channel")).toBe("messenger")
    expect(menu?.getAttribute("data-source-id")).toBe("review:review-1")
    expect(notice()).toBeUndefined()
  })

  test("a review thread has no saved replies shortcut on its text box", () => {
    render(reviewThread())
    expect(container.querySelector('[data-testid="quick-replies"]')).toBeNull()
  })

  test("a comment thread keeps it", () => {
    render(reviewThread({ sourceId: "post-9", review: null }))
    expect(
      container.querySelector('[data-testid="quick-replies"]'),
    ).not.toBeNull()
  })

  test.each([
    [
      "the reviewer removed the review",
      { review: review({ deletedAt: new Date("2026-12-06T00:00:00Z") }) },
      "reviews.repliesClosed",
    ],
    [
      "its Page is disconnected",
      { review: review({ inboxConnected: false }) },
      "reviews.inboxDisconnected",
    ],
    [
      "the review is gone",
      { review: null },
      'reviews.unavailable {"brand":"Acme Chat"}',
    ],
    [
      "the contact has no inbox on the review's Page",
      { contactInboxes: [contactInboxes[0]] },
      "reviews.noContactInbox",
    ],
  ])("is replaced by a status notice when %s", (_name, overrides, expected) => {
    render(reviewThread(overrides))

    expect(notice()).toBe(expected)
    expect(container.querySelector("textarea")).toBeNull()
    expect(container.querySelector('button[type="submit"]')).toBeNull()
    // Tagging does not depend on the reply, so it stays.
    expect(container.querySelector('[data-testid="tag-grid"]')).not.toBeNull()
  })

  test("while the review has not loaded there is neither a composer nor a notice, only a skeleton", () => {
    render(reviewThread({ review: undefined }))

    expect(notice()).toBeUndefined()
    expect(container.querySelector("textarea")).toBeNull()
    expect(container.textContent).not.toContain("reviews.unavailable")
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
  })
})
